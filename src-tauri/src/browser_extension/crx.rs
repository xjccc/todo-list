//! Local, developer-signed CRX3 per Chromium's components/crx_file/crx3.proto.
//! Only the in-memory extension files are archived, never the signing directory.
use ring::{
    digest::{SHA256, digest},
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair},
};
use std::io::{Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub(super) fn public_key_der(key: &EcdsaKeyPair) -> Vec<u8> {
    // X.509 SubjectPublicKeyInfo for id-ecPublicKey + prime256v1, followed
    // by the uncompressed 65-byte SEC1 point returned by ring.
    const PREFIX: &[u8] = &[
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
        0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ];
    [PREFIX, key.public_key().as_ref()].concat()
}

pub(super) fn archive(files: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    if !files.iter().any(|&(name, _)| name == "manifest.json") {
        return Err("扩展缺少 manifest.json".into());
    }
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for &(name, bytes) in files {
        if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\', ':', '\0']) {
            return Err("扩展文件名无效".into());
        }
        zip.start_file(name, options)
            .map_err(|_| "无法创建扩展文件")?;
        zip.write_all(bytes).map_err(|_| "无法写入扩展内容")?;
    }
    Ok(zip.finish().map_err(|_| "无法完成扩展打包")?.into_inner())
}

// CRX3 uses only length-delimited protobuf fields (wire type 2) here.
fn field(out: &mut Vec<u8>, number: usize, bytes: &[u8]) {
    for mut value in [(number << 3) | 2, bytes.len()] {
        while value >= 128 {
            out.push((value as u8) | 128);
            value >>= 7;
        }
        out.push(value as u8);
    }
    out.extend_from_slice(bytes);
}

pub(super) fn pack(key: &EcdsaKeyPair, files: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    let zip = archive(files)?;
    let public = public_key_der(key);
    let mut signed_header = Vec::new();
    field(
        &mut signed_header,
        1,
        &digest(&SHA256, &public).as_ref()[..16],
    );
    let mut message = b"CRX3 SignedData\0".to_vec();
    message.extend_from_slice(&(signed_header.len() as u32).to_le_bytes());
    message.extend_from_slice(&signed_header);
    message.extend_from_slice(&zip);
    let signature = key
        .sign(&SystemRandom::new(), &message)
        .map_err(|_| "扩展签名失败")?;

    let mut proof = Vec::new();
    field(&mut proof, 1, &public);
    field(&mut proof, 2, signature.as_ref());
    let mut header = Vec::new();
    field(&mut header, 3, &proof);
    field(&mut header, 10000, &signed_header);

    let mut crx = b"Cr24\x03\0\0\0".to_vec();
    crx.extend_from_slice(&(header.len() as u32).to_le_bytes());
    crx.extend_from_slice(&header);
    crx.extend_from_slice(&zip);
    Ok(crx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{
        ECDSA_P256_SHA256_ASN1, ECDSA_P256_SHA256_ASN1_SIGNING, UnparsedPublicKey,
    };
    use std::io::Read;

    fn signing_key() -> EcdsaKeyPair {
        let rng = SystemRandom::new();
        let algorithm = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let der = EcdsaKeyPair::generate_pkcs8(algorithm, &rng).unwrap();
        EcdsaKeyPair::from_pkcs8(algorithm, der.as_ref(), &rng).unwrap()
    }

    fn split_field<'a>(data: &'a [u8], tag: &[u8]) -> (&'a [u8], &'a [u8]) {
        let (&first, tail) = data.strip_prefix(tag).unwrap().split_first().unwrap();
        if first < 128 {
            return tail.split_at(first as usize);
        }
        let (&second, tail) = tail.split_first().unwrap();
        assert!(second < 128);
        tail.split_at(usize::from(first & 127) + usize::from(second) * 128)
    }

    #[test]
    fn developer_signature_binds_the_extension_id_and_archive() {
        let key = signing_key();
        let bytes = pack(&key, &[("manifest.json", b"{}"), ("popup.js", b"ok")]).unwrap();
        assert_eq!(&bytes[..8], b"Cr24\x03\0\0\0");
        let length = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
        let (header, zip) = bytes[12..].split_at(length);
        let (proof, remainder) = split_field(header, &[0x1a]);
        let (signed, end) = split_field(remainder, &[0x82, 0xf1, 0x04]);
        assert!(end.is_empty());
        let (public, rest) = split_field(proof, &[0x0a]);
        let (signature, end) = split_field(rest, &[0x12]);
        assert!(end.is_empty());
        assert_eq!(public, public_key_der(&key));
        assert_eq!(&signed[..2], &[0x0a, 16]);
        assert_eq!(&signed[2..], &digest(&SHA256, public).as_ref()[..16]);
        let verifier = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key.public_key());
        let mut message = [b"CRX3 SignedData\0\x12\0\0\0".as_slice(), signed, zip].concat();
        verifier.verify(&message, signature).unwrap();
        message.pop();
        assert!(verifier.verify(&message, signature).is_err());
        let mut archive = zip::ZipArchive::new(Cursor::new(zip)).unwrap();
        assert_eq!(archive.len(), 2);
        let mut body = String::new();
        archive
            .by_name("popup.js")
            .unwrap()
            .read_to_string(&mut body)
            .unwrap();
        assert_eq!(body, "ok");
    }

    #[test]
    fn reject_missing_manifest_and_non_flat_or_duplicate_entries() {
        assert!(archive(&[]).is_err());
        for bad in ["../x", "dir\\file", "a:b", "manifest.json"] {
            assert!(archive(&[("manifest.json", b"{}"), (bad, b"x")]).is_err());
        }
    }
}

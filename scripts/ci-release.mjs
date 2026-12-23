/** Deterministic package/version contract, shared by CI and tagged release. */
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, copyFile, writeFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const targets = {
  "aarch64-apple-darwin": { slug: "macos-arm64", bundles: [["dmg", ".dmg"]] },
  "universal-apple-darwin": { slug: "macos-universal", bundles: [["dmg", ".dmg"]] },
  "x86_64-pc-windows-msvc": { slug: "windows-x64", bundles: [["nsis", ".exe"], ["msi", ".msi"]] },
};
function tomlField(text, field) {
  return text.match(new RegExp(`^${field}\\s*=\\s*"([^"]+)"\\s*$`, "m"))?.[1];
}
export function validateVersions({ pkg, tauri, cargo, lock }, tag) {
  const packageSection = cargo.match(/^\[package\]\s*$([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] ?? "";
  const lockPackage = lock.split(/^\[\[package\]\]\s*$/m).filter(section => tomlField(section, "name") === pkg.name);
  const versions = [pkg.version, tauri.version, tomlField(packageSection, "version"), lockPackage.length === 1 ? tomlField(lockPackage[0], "version") : undefined];
  const version = versions[0];
  assert(typeof version === "string" && stable.test(version), "Expected stable X.Y.Z package version");
  assert(versions.every(value => value === version), "package.json, tauri.conf.json, Cargo.toml and Cargo.lock must have the same version");
  if (tag !== undefined) assert.equal(tag, `v${version}`, "Tag must be exactly vX.Y.Z matching project version");
  return version;
}
export async function projectVersion(root, tag) {
  const read = path => readFile(join(root,path),"utf8");
  return validateVersions({
    pkg: JSON.parse(await read("package.json")),
    tauri: JSON.parse(await read("src-tauri/tauri.conf.json")),
    cargo: await read("src-tauri/Cargo.toml"),
    lock: await read("src-tauri/Cargo.lock"),
  },tag);
}
function fileNames(version, mode, target) {
  assert(Object.hasOwn(targets,target),"Unexpected target");
  assert(["ci","release"].includes(mode),"Unexpected package mode");
  assert(mode === "ci" ? target !== "universal-apple-darwin" : target !== "aarch64-apple-darwin","Unexpected package mode/target pair");
  const { slug,bundles } = targets[target];
  const label = mode === "release" ? (slug.startsWith("macos") ? "-notarized" : "-signed") : (slug.startsWith("macos") ? "-ADHOC-UNNOTARIZED" : "-UNSIGNED");
  const selected=mode==="release"&&target==="universal-apple-darwin"?[...bundles,["macos",".app.tar.gz"]]:bundles;
  return selected.map(([kind,ext]) => ({kind,ext,updater:mode==="release"&&ext!==".dmg",name:`todo-list-${version}-${slug}${label}${kind === "nsis" ? "-setup" : ""}${ext}` }));
}
function signedNames(version, target){
  return fileNames(version,"release",target).flatMap(f=>f.updater?[f.name,f.name+".sig"]:[f.name]).sort();
}
function macReleaseContract(version){
  const updateArchive=`todo-list-${version}-macos-universal-notarized.app.tar.gz`;
  return {
    names:signedNames(version,"universal-apple-darwin"),
    platformFiles:{"darwin-aarch64":updateArchive,"darwin-x86_64":updateArchive},
  };
}
function fullReleaseContract(version){
  const mac=macReleaseContract(version);
  return {
    names:mac.names.concat(signedNames(version,"x86_64-pc-windows-msvc")).sort(),
    platformFiles:{
      ...mac.platformFiles,
      "windows-x86_64-nsis":`todo-list-${version}-windows-x64-signed-setup.exe`,
      "windows-x86_64-msi":`todo-list-${version}-windows-x64-signed.msi`,
    },
  };
}
export async function releaseNotes(root,tag){
  const version=await projectVersion(root,tag);
  const content=await readFile(join(root,"docs","release-notes.md"),"utf8");
  const sections=content.split(/^## (.+)\s*$/m);
  const index=sections.findIndex((value,i)=>i%2===1&&value.trim()===version);
  assert(index>=1,"Missing release notes for current stable version");
  const notes=sections[index+1].trim();
  assert(notes.length>0&&Array.from(notes).length<=4000,"Invalid release notes length");
  return notes;
}
const digest = async file => createHash("sha256").update(await readFile(file)).digest("hex");

export async function stagePackages(root, mode, target, output) {
  const version = await projectVersion(root);
  const files = fileNames(version,mode,target);
  const bundle = join(root,"src-tauri","target",target,"release","bundle");
  // Validate every expected bundle before touching the staging directory.
  const source = [];
  for (const f of files) {
    const folder = join(bundle,f.kind);
    const matches = (await readdir(folder,{withFileTypes:true})).filter(item => item.isFile() && item.name.endsWith(f.ext));
    assert.equal(matches.length,1,`Expected exactly one ${f.ext} in ${folder}`);
    const path = join(folder,matches[0].name);
    assert((await stat(path)).size>0,`Empty package ${f.ext}`);
    source.push({ path,name:f.name });
    if(f.updater){
      const signature=path+".sig";
      const text=(await readFile(signature,"utf8")).trim();
      assert(text.length>0&&text.length<=16*1024,"Missing or invalid updater signature");
      source.push({path:signature,name:f.name+".sig"});
    }
  }
  // Never append to potentially stale artifacts from another build.
  await mkdir(output);
  for (const f of source) {
    const outputPath = join(output,f.name);
    await copyFile(f.path,outputPath);
    await writeFile(outputPath+".sha256",`${await digest(outputPath)}  ${f.name}\n`,{flag:"wx"});
  }
}
async function verifyReleasePackages(root, tag, output, releaseContract) {
  const version = await projectVersion(root,tag);
  const {names:expected,platformFiles}=releaseContract(version);
  const entries = await readdir(output,{withFileTypes:true});
  assert(entries.every(f=>f.isFile()),"Package staging must contain regular files only");
  assert.deepEqual(entries.map(f=>f.name).sort(),expected.flatMap(name=>[name,name+".sha256"]).sort(),"Release package list must match signed installers, update archive, signatures, and digests");
  let sums="";
  for (const name of expected) {
    const path = join(output,name);
    assert((await stat(path)).size>0,`Empty package ${name}`);
    const line = `${await digest(path)}  ${name}\n`;
    assert.equal(await readFile(path+".sha256","utf8"),line,`Digest mismatch for ${name}`);
    sums += line;
  }
  const platforms={};
  for(const [platform,name] of Object.entries(platformFiles)){
    const signature=(await readFile(join(output,name+".sig"),"utf8")).trim();
    assert(signature.length>0&&signature.length<=16*1024,"Missing updater signature");
    platforms[platform]={url:`https://github.com/xjccc/todo-list/releases/download/${tag}/${name}`,signature};
  }
  const manifest={version,notes:await releaseNotes(root,tag),pub_date:new Date().toISOString(),platforms};
  const manifestPath=join(output,"latest.json");
  await writeFile(manifestPath,JSON.stringify(manifest,null,2)+"\n",{flag:"wx"});
  sums+=`${await digest(manifestPath)}  latest.json\n`;
  await writeFile(join(output,"SHA256SUMS.txt"),sums,{flag:"wx"});
}
export async function verifyPackages(root, tag, output) {
  return verifyReleasePackages(root,tag,output,fullReleaseContract);
}
export async function verifyMacPackages(root, tag, output) {
  return verifyReleasePackages(root,tag,output,macReleaseContract);
}
async function verifyRequiredAssetDigest(asset, path) {
  assert.equal(asset.digest,`sha256:${await digest(path)}`,`Remote asset digest mismatch: ${asset.name}`);
}
async function verifyOptionalAssetDigest(asset, path) {
  if(asset.digest)await verifyRequiredAssetDigest(asset,path);
}
async function verifyReceipt(root, tag, output, receiptPath, releaseContract, verifyAssetDigest) {
  const version = await projectVersion(root,tag);
  const expected=releaseContract(version).names.concat("latest.json","SHA256SUMS.txt").sort();
  const receipt=JSON.parse(await readFile(receiptPath,"utf8"));
  assert.equal(receipt.tagName,tag,"Unexpected remote tag");
  assert.equal(receipt.isDraft,true,"Release must remain a draft");
  assert(Array.isArray(receipt.assets),"Missing release assets");
  assert.deepEqual(receipt.assets.map(a=>a.name).sort(),expected,"Remote release assets incomplete or unexpected");
  for(const asset of receipt.assets){
    const path=join(output,asset.name);
    assert.equal(asset.size,(await stat(path)).size,`Remote asset size mismatch: ${asset.name}`);
    await verifyAssetDigest(asset,path);
  }
}
export async function verifyReleaseReceipt(root, tag, output, receiptPath) {
  return verifyReceipt(root,tag,output,receiptPath,fullReleaseContract,verifyOptionalAssetDigest);
}
export async function verifyMacReleaseReceipt(root, tag, output, receiptPath) {
  return verifyReceipt(root,tag,output,receiptPath,macReleaseContract,verifyRequiredAssetDigest);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, modeOrTag, targetOrOutput, output] = process.argv;
  const root = process.cwd();
  if (action === "version") console.log(await projectVersion(root,modeOrTag));
  else if(action==="notes") console.log(await releaseNotes(root,modeOrTag));
  else if (action === "stage") await stagePackages(root,modeOrTag,targetOrOutput,resolve(output));
  else if (action === "verify") await verifyPackages(root,modeOrTag,resolve(targetOrOutput));
  else if (action === "receipt") await verifyReleaseReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output));
  else if (action === "verify-macos") await verifyMacPackages(root,modeOrTag,resolve(targetOrOutput));
  else if (action === "receipt-macos") await verifyMacReleaseReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output));
  else throw new Error("Usage: ci-release.mjs version [vX.Y.Z] | notes vX.Y.Z | stage ci/release target output | verify/verify-macos vX.Y.Z output | receipt/receipt-macos vX.Y.Z output receipt.json");
}

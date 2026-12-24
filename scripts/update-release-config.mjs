// Official build override for explicit updater-signed release only. Public key is
// configured by the maintainer; never generate keys or accept a fake fallback.
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const publicKey=process.env.DESKTOP_UPDATER_PUBLIC_KEY?.trim()??"";
assert(publicKey.length>0 && publicKey.length<16*1024,"Missing DESKTOP_UPDATER_PUBLIC_KEY");
const text=Buffer.from(publicKey,"base64").toString("utf8");
assert(text.startsWith("untrusted comment: ")&&text.split(/\r?\n/)[1]?.length>=40,"Invalid Tauri updater public-key file content");
assert(process.env.TAURI_SIGNING_PRIVATE_KEY?.trim(),"Missing TAURI_SIGNING_PRIVATE_KEY");
assert(process.argv[2],"Missing temporary configuration destination");
await writeFile(process.argv[2],JSON.stringify({
  bundle:{createUpdaterArtifacts:true},
  plugins:{updater:{
    pubkey:publicKey,endpoints:["https://github.com/xjccc/todo-list/releases/latest/download/latest.json"],
    requireSignedVersion:true,allowDowngrades:false,windows:{installMode:"passive"}
  }}
}),{flag:"wx"});

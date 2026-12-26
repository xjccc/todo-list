import { windowsBuildArguments } from "../scripts/build-windows.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, copyFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { validateVersions, projectVersion, stagePackages, verifyPackages, verifyReleaseReceipt, verifyMacPackages, verifyMacReleaseReceipt, verifyUnsignedPackages, verifyUnsignedReleaseReceipt, windowsSigningMode, releaseNotes, releaseBody } from "../scripts/ci-release.mjs";

async function releaseWorkflow(file) {
  const yaml = await readFile(join(".github/workflows", file), "utf8");
  if (file !== "release.yml") return yaml;
  const entry = "run: bash scripts/prepare-desktop-draft.sh";
  assert(yaml.includes(entry));
  return yaml.replace(entry, () => draftScript);
}
const draftScript = await readFile("scripts/prepare-desktop-draft.sh", "utf8");

const version = "0.1.0";
const metadata = {
  pkg: { name:"todo-list", version }, tauri:{version},
  cargo:`[package]\nname = "todo-list"\nversion = "${version}"\n[dependencies]\n`,
  lock:`version = 4\n\n[[package]]\nname = "other"\nversion = "9.0.0"\n\n[[package]]\nname = "todo-list"\nversion = "${version}"\n`,
};

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"todo-release-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"src-tauri"));
  await mkdir(join(root,"docs/release-notes"),{recursive:true});
  await writeFile(join(root,"docs/release-notes/v0.1.0.md"),"# v0.1.0 · Fixture\n\n## Features\nSynthetic release notes.\n\n## Fixes\nSynthetic repair.\n");
  await writeFile(join(root,"package.json"),JSON.stringify(metadata.pkg));
  await writeFile(join(root,"src-tauri/tauri.conf.json"),JSON.stringify(metadata.tauri));
  await writeFile(join(root,"src-tauri/Cargo.toml"),metadata.cargo);
  await writeFile(join(root,"src-tauri/Cargo.lock"),metadata.lock);
  return root;
}
async function bundle(root,target,kind,name,bytes="synthetic-not-a-real-installer"){
  const directory=join(root,"src-tauri","target",target,"release","bundle",kind);
  await mkdir(directory,{recursive:true});
  const path=join(directory,name);
  await writeFile(path,bytes);
  return path;
}
async function stageMacSigned(root){
  await bundle(root,"universal-apple-darwin","dmg","测试_0.1.0_universal.dmg");
  await bundle(root,"universal-apple-darwin","macos","测试.app.tar.gz");
  await bundle(root,"universal-apple-darwin","macos","测试.app.tar.gz.sig","synthetic-fixture-signature-not-a-real-key");
  const output=join(root,"mac");
  await stagePackages(root,"release","universal-apple-darwin",output);
  return output;
}
async function stageFullRelease(root, mode="release"){
  await stageMacSigned(root);
  await bundle(root,"x86_64-pc-windows-msvc","nsis","测试_0.1.0_x64-setup.exe");
  await bundle(root,"x86_64-pc-windows-msvc","nsis","测试_0.1.0_x64-setup.exe.sig","synthetic-fixture-signature-not-a-real-key");
  await bundle(root,"x86_64-pc-windows-msvc","msi","测试_0.1.0_x64.msi");
  await bundle(root,"x86_64-pc-windows-msvc","msi","测试_0.1.0_x64.msi.sig","synthetic-fixture-signature-not-a-real-key");
  await stagePackages(root,mode,"x86_64-pc-windows-msvc",join(root,"win"));
  const merged=join(root,"combined");await mkdir(merged);
  for(const dir of ["mac","win"]){
    for(const name of await readdir(join(root,dir))) await copyFile(join(root,dir,name),join(merged,name));
  }
  return merged;
}

test("project metadata and exact stable tag",async()=>{
  const actual=JSON.parse(await readFile(join(process.cwd(),"package.json"),"utf8")).version;
  assert.equal(await projectVersion(process.cwd(),`v${actual}`),actual);
  assert.match(await releaseNotes(process.cwd(),`v${actual}`),/^# v/);
  assert.equal(validateVersions(metadata),version);
  const nextVersion="0.2.0";
  const next={pkg:{...metadata.pkg,version:nextVersion},tauri:{version:nextVersion},cargo:metadata.cargo.replace(version,nextVersion),lock:metadata.lock.replace(version,nextVersion)};
  assert.equal(validateVersions(next,"v0.2.0"),nextVersion);
  assert.throws(()=>validateVersions(next,"v0.1.0"),/Tag/);
  for(const tag of ["0.1.0","v0.1.1","v01.1.0","v0.1.0-rc.1","v0.1.0/foo"]) assert.throws(()=>validateVersions(metadata,tag),/Tag/);
});
test("release notes are mandatory per exact stable tag and preserve Markdown sections",async t=>{
  const root=await fixture(t);
  const path=join(root,"docs/release-notes/v0.1.0.md");
  const notes=await releaseNotes(root,"v0.1.0");
  assert.match(notes,/^# v0\.1\.0 · Fixture/);
  assert.match(notes,/## Features[\s\S]*## Fixes[\s\S]*Synthetic repair/);
  await assert.rejects(releaseNotes(root),/explicit/);
  await assert.rejects(releaseNotes(root,"v0.1.1"),/Tag/);
  await assert.rejects(releaseNotes(root,"v0.1.0/../v0.1.0"),/Tag/);
  await rm(path);
  await writeFile(join(root,"docs/release-notes.md"),"# Old format\n\n## 0.1.0\nLegacy description.\n");
  await assert.rejects(releaseNotes(root,"v0.1.0"),/Missing release notes/);
  for(const invalid of [
    "# v0.1.1\n\nWrong release.",
    "# v0.1.0",
    "# v0.1.0\n\n# v0.1.0\n\nDuplicate version.",
    "# v0.1.0\n\n"+"a".repeat(4000),
    "# v0.1.0\n\nNull\0byte",
  ]){
    await writeFile(path,invalid);
    await assert.rejects(releaseNotes(root,"v0.1.0"),/Release notes|Invalid release notes/);
  }
  await rm(path);
  await mkdir(path);
  await assert.rejects(releaseNotes(root,"v0.1.0"),/regular file/);
});

test("release body includes version features, exact platform install names and verified commit",async t=>{
  const root=await fixture(t),commit="a".repeat(40);
  for(const mode of ["macos","desktop"]){
    const body=await releaseBody(root,"v0.1.0",mode,commit);
    assert.match(body,/## Features[\s\S]*## Fixes/);
    assert.match(body,/todo-list-0\.1\.0-macos-universal-notarized\.dmg/);
    assert.match(body,/SHA256SUMS\.txt/);
    assert.match(body,/管理员完成实际安装与升级验收/);
    assert(body.includes("https://github.com/xjccc/todo-list/commit/"+commit));
    if(mode==="macos"){
      assert.doesNotMatch(body,/windows-x64-signed/);
      assert.match(body,/Windows 安装包不在本发行资产中/);
    }else{
      assert.match(body,/todo-list-0\.1\.0-windows-x64-signed-setup\.exe/);
      assert.match(body,/todo-list-0\.1\.0-windows-x64-signed\.msi/);
    }
  }
  await assert.rejects(releaseBody(root,"v0.1.0","bad",commit),/platform/);
  await assert.rejects(releaseBody(root,"v0.1.0","macos","main"),/commit SHA/);
});

test("both signed workflows validate notes from the verified commit and create draft only",async()=>{
  for(const [workflow,mode,commit] of [
    ["mac-signing-verification.yml","macos","GITHUB_SHA"],
    ["release.yml","desktop","COMMIT"],
  ]){
    const text=await releaseWorkflow(workflow);
    assert.match(text,/git cat-file -e .*docs\/release-notes\/.*\.md/);
    assert.match(text,/git diff --exit-code .*docs\/release-notes\/.*\.md/);
    assert(text.includes(`node scripts/ci-release.mjs body "$TAG" ${mode} "$${commit}"`));
    assert.match(text,/gh release create[\s\S]*--draft[\s\S]*--notes-file/);
    assert.doesNotMatch(text,/gh release edit[\s\S]*--draft=false/);
    assert.match(text,/node scripts\/ci-release\.mjs receipt(?:-macos)?/);
  }
});
test("reject inconsistent Cargo, tauri, lock and non-stable version",()=>{
  assert.throws(()=>validateVersions({...metadata,cargo:metadata.cargo.replace(version,"0.2.0")}),/same version/);
  assert.throws(()=>validateVersions({...metadata,tauri:{version:"0.2.0"}}),/same version/);
  assert.throws(()=>validateVersions({...metadata,lock:metadata.lock.replace(version,"0.2.0")}),/same version/);
  assert.throws(()=>validateVersions({...metadata,pkg:{...metadata.pkg,version:"0.1.0-rc"}}),/stable/);
  assert.throws(()=>validateVersions({...metadata,lock:metadata.lock+metadata.lock}),/same version/);
});
test("test installers labeled unnotarized/unsigned, digest and no overwrite",async t=>{
  const root=await fixture(t);
  await bundle(root,"aarch64-apple-darwin","dmg","中文.dmg");
  const output=join(root,"mac-ci");
  await stagePackages(root,"ci","aarch64-apple-darwin",output);
  const name="todo-list-0.1.0-macos-arm64-ADHOC-UNNOTARIZED.dmg";
  assert.deepEqual((await readdir(output)).sort(),[name,name+".sha256"].sort());
  assert.match(await readFile(join(output,name+".sha256"),"utf8"),/^\w{64}  todo-list-/);
  await assert.rejects(stagePackages(root,"ci","aarch64-apple-darwin",output),/EEXIST/);
  await assert.rejects(stagePackages(root,"release","aarch64-apple-darwin",join(root,"bad")),/mode\/target/);
});
test("missing, duplicate and empty installers fail closed",async t=>{
  const root=await fixture(t);
  await bundle(root,"x86_64-pc-windows-msvc","nsis","app.exe");
  await assert.rejects(stagePackages(root,"ci","x86_64-pc-windows-msvc",join(root,"missing")));
  await bundle(root,"x86_64-pc-windows-msvc","msi","first.msi");
  await bundle(root,"x86_64-pc-windows-msvc","msi","second.msi");
  await assert.rejects(stagePackages(root,"ci","x86_64-pc-windows-msvc",join(root,"duplicate")),/exactly one/);
  await bundle(root,"aarch64-apple-darwin","dmg","empty.dmg","");
  await assert.rejects(stagePackages(root,"ci","aarch64-apple-darwin",join(root,"empty")),/Empty/);
});
test("signed-type installer/archive/signature fixtures and manifest have exact checksums",async t=>{
  const root=await fixture(t);
  const merged=await stageFullRelease(root);
  await verifyPackages(root,"v0.1.0",merged);
  const sums=await readFile(join(merged,"SHA256SUMS.txt"),"utf8");
  assert.equal(sums.trim().split("\n").length,8);
  const manifest=JSON.parse(await readFile(join(merged,"latest.json"),"utf8"));
  assert.equal(manifest.version,"0.1.0");
  assert.equal(manifest.notes,await releaseNotes(root,"v0.1.0"));
  assert.deepEqual(manifest.platforms["darwin-aarch64"],manifest.platforms["darwin-x86_64"]);
  assert.match(manifest.platforms["windows-x86_64-msi"].url,/v0.1.0\/todo-list-0.1.0-windows-x64-signed.msi$/);
  assert.match(manifest.platforms["windows-x86_64-nsis"].url,/signed-setup.exe$/);
  assert.equal(manifest.platforms["windows-x86_64-msi"].signature,"synthetic-fixture-signature-not-a-real-key");
  assert.match(sums,/latest.json/);
  assert.match(sums,/macos-universal-notarized\.dmg/);
  assert.match(sums,/windows-x64-signed-setup\.exe/);
  assert.match(sums,/windows-x64-signed\.msi/);
});
test("release rejects changed package, extra unsigned artifact and missing digest",async t=>{
  const root=await fixture(t);
  const merged=await stageFullRelease(root);
  const win="todo-list-0.1.0-windows-x64-signed.msi";
  await writeFile(join(merged,win),"changed");
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/Digest mismatch/);
  await copyFile(join(root,"win",win),join(merged,win));
  await writeFile(join(merged,"UNSIGNED.exe"),"untrusted");
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/package list/);
  await rm(join(merged,"UNSIGNED.exe"));
  await rm(join(merged,win+".sha256"));
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/package list/);
});

test("remote draft receipt requires correct version, draft state, exact assets and byte size",async t=>{
  const root=await fixture(t);
  const merged=await stageFullRelease(root);
  await verifyPackages(root,"v0.1.0",merged);
  const names=(await readdir(merged)).filter(name=>!name.endsWith(".sha256"));
  const assets=await Promise.all(names.map(async name=>({name,size:(await stat(join(merged,name))).size})));
  const receipt=join(root,"receipt.json");
  const write=async value=>writeFile(receipt,JSON.stringify(value));
  await write({tagName:"v0.1.0",isDraft:true,assets});
  await verifyReleaseReceipt(root,"v0.1.0",merged,receipt);
  await write({tagName:"v0.1.0",isDraft:false,assets});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/draft/);
  await write({tagName:"v0.1.0",isDraft:true,assets:assets.slice(1)});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/incomplete/);
  await write({tagName:"v0.1.0",isDraft:true,assets:assets.map((a,i)=>i===0?{...a,size:a.size+1}:a)});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/size mismatch/);
});

const macDmg="todo-list-0.1.0-macos-universal-notarized.dmg";
const macArchive="todo-list-0.1.0-macos-universal-notarized.app.tar.gz";
const macAssets=[macDmg,macArchive,macArchive+".sig","latest.json","SHA256SUMS.txt"].sort();
const cliPath=fileURLToPath(new URL("../scripts/ci-release.mjs",import.meta.url));
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");

test("Mac-only CLI creates exact signed universal update manifest and checksums without Windows",async t=>{
  const root=await fixture(t);
  const output=await stageMacSigned(root);
  await assert.rejects(verifyPackages(root,"v0.1.0",output),/package list/);
  execFileSync(process.execPath,[cliPath,"verify-macos","v0.1.0",output],{cwd:root});
  const manifest=JSON.parse(await readFile(join(output,"latest.json"),"utf8"));
  assert.equal(manifest.version,"0.1.0");
  assert.deepEqual(Object.keys(manifest.platforms).sort(),["darwin-aarch64","darwin-x86_64"]);
  assert.deepEqual(manifest.platforms["darwin-aarch64"],manifest.platforms["darwin-x86_64"]);
  assert.deepEqual(manifest.platforms["darwin-aarch64"],{
    url:`https://github.com/xjccc/todo-list/releases/download/v0.1.0/${macArchive}`,
    signature:"synthetic-fixture-signature-not-a-real-key",
  });
  assert.deepEqual((await readdir(output)).filter(name=>!name.endsWith(".sha256")).sort(),macAssets);
  const lines=await Promise.all(macAssets.filter(name=>name!=="SHA256SUMS.txt").map(async name=>`${sha256(await readFile(join(output,name)))}  ${name}`));
  assert.deepEqual((await readFile(join(output,"SHA256SUMS.txt"),"utf8")).trim().split("\n").sort(),lines.sort());
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/package list/);
});

test("Mac-only verification rejects wrong tag, missing signature or digest, tampering, and mixed or extra packages",async t=>{
  const root=await fixture(t);
  const mixed=await stageFullRelease(root);
  const output=join(root,"mac");
  await assert.rejects(verifyMacPackages(root,"v0.1.0",mixed),/package list/);
  await assert.rejects(verifyMacPackages(root,"v0.1.1",output),/Tag/);
  const signature=join(output,macArchive+".sig");
  const bytes=await readFile(signature);
  await rm(signature);
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/package list/);
  await writeFile(signature,bytes);
  const digestFile=join(output,macDmg+".sha256");
  const digestBytes=await readFile(digestFile);
  await rm(digestFile);
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/package list/);
  await writeFile(digestFile,digestBytes);
  const dmg=join(output,macDmg);
  const dmgBytes=await readFile(dmg);
  await writeFile(dmg,"tampered");
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/Digest mismatch/);
  await writeFile(dmg,dmgBytes);
  await writeFile(join(output,"unexpected.exe"),"unsigned");
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/package list/);
  await rm(join(output,"unexpected.exe"));
  await writeFile(signature," ");
  await writeFile(signature+".sha256",`${sha256(Buffer.from(" "))}  ${macArchive}.sig\n`);
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/Missing updater signature/);
  assert(!(await readdir(output)).includes("latest.json"));
});

test("Mac-only remote draft receipt requires exact five assets, correct sizes and SHA-256 digests",async t=>{
  const root=await fixture(t);
  const output=await stageMacSigned(root);
  await verifyMacPackages(root,"v0.1.0",output);
  const assets=await Promise.all(macAssets.map(async name=>({name,size:(await stat(join(output,name))).size,digest:`sha256:${sha256(await readFile(join(output,name)))}`})));
  const receipt=join(root,"receipt.json");
  const valid={tagName:"v0.1.0",isDraft:true,assets};
  const write=async value=>writeFile(receipt,JSON.stringify(value));
  const verify=()=>verifyMacReleaseReceipt(root,"v0.1.0",output,receipt);
  await write(valid);
  execFileSync(process.execPath,[cliPath,"receipt-macos","v0.1.0",output,receipt],{cwd:root});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",output,receipt),/incomplete/);
  await write({...valid,tagName:"v0.1.1"});
  await assert.rejects(verify(),/remote tag/);
  await write({...valid,isDraft:false});
  await assert.rejects(verify(),/draft/);
  await write({...valid,assets:assets.slice(1)});
  await assert.rejects(verify(),/incomplete/);
  await write({...valid,assets:[...assets,{name:"windows.exe",size:1}]});
  await assert.rejects(verify(),/incomplete/);
  await write({...valid,assets:[...assets,assets[0]]});
  await assert.rejects(verify(),/incomplete/);
  await write({...valid,assets:assets.map((a,i)=>i===0?{...a,size:a.size+1}:a)});
  await assert.rejects(verify(),/size mismatch/);
  await write({...valid,assets:assets.map((a,i)=>i===0?{...a,digest:"sha256:"+"0".repeat(64)}:a)});
  await assert.rejects(verify(),/digest mismatch/);
  await write({...valid,assets:assets.map((a,i)=>i===0?{name:a.name,size:a.size}:a)});
  await assert.rejects(verify(),/digest mismatch/);
});

test("release stage rejects missing updater signature",async t=>{
  const root=await fixture(t);
  await bundle(root,"universal-apple-darwin","dmg","test.dmg");
  await bundle(root,"universal-apple-darwin","macos","test.app.tar.gz");
  await assert.rejects(stagePackages(root,"release","universal-apple-darwin",join(root,"missing-sig")));
});

test("Windows direct argv keeps bundle types and cargo delimiter, release never uses no-sign",()=>{
 const base=["build","--ci","--target","x86_64-pc-windows-msvc","--bundles","nsis","msi"];
 assert.deepEqual(windowsBuildArguments("ci"),[...base,"--no-sign","--","--locked"]);
 const paths=["C:/path with space/signing.json","C:/path with space/updater.json"];
 assert.deepEqual(windowsBuildArguments("release",paths),[...base,"--config",paths[0],"--config",paths[1],"--","--locked"]);
 assert.throws(()=>windowsBuildArguments("release",[]));
 assert.throws(()=>windowsBuildArguments("ci",["config.json"]));
});

test("unsigned Windows release keeps updater signing, and requires exactly one updater config",()=>{
  const base=["build","--ci","--target","x86_64-pc-windows-msvc","--bundles","nsis","msi"];
  assert.deepEqual(windowsBuildArguments("release-unsigned",["C:/temp/updater.json"]),[...base,"--config","C:/temp/updater.json","--","--locked"]);
  for(const configs of [[],["signing.json","updater.json"],["--no-sign"]]){
    assert.throws(()=>windowsBuildArguments("release-unsigned",configs));
  }
  for(const valid of ["signed","unsigned"]) assert.equal(windowsSigningMode(valid),valid);
  for(const invalid of [undefined,"","signed ","Signed","unknown"]) assert.throws(()=>windowsSigningMode(invalid),/signed or unsigned/);
});

test("unsigned release has exact Windows signature assets and a strict four-platform manifest",async t=>{
  const root=await fixture(t),output=await stageFullRelease(root,"release-unsigned");
  const nsis="todo-list-0.1.0-windows-x64-unsigned-setup.exe";
  const msi="todo-list-0.1.0-windows-x64-unsigned.msi";
  await assert.rejects(verifyPackages(root,"v0.1.0",output),/package list/);
  await assert.rejects(verifyMacPackages(root,"v0.1.0",output),/package list/);
  execFileSync(process.execPath,[cliPath,"verify-unsigned","v0.1.0",output],{cwd:root});
  const manifest=JSON.parse(await readFile(join(output,"latest.json"),"utf8"));
  assert.deepEqual(Object.keys(manifest.platforms).sort(),["darwin-aarch64","darwin-x86_64","windows-x86_64-msi","windows-x86_64-nsis"]);
  assert.deepEqual(manifest.platforms["darwin-aarch64"],manifest.platforms["darwin-x86_64"]);
  for(const [key,name] of [["windows-x86_64-nsis",nsis],["windows-x86_64-msi",msi]]){
    assert.deepEqual(manifest.platforms[key],{url:`https://github.com/xjccc/todo-list/releases/download/v0.1.0/${name}`,signature:"synthetic-fixture-signature-not-a-real-key"});
  }
  const names=[...macAssets,nsis,nsis+".sig",msi,msi+".sig"].sort();
  assert.deepEqual((await readdir(output)).filter(name=>!name.endsWith(".sha256")).sort(),names);
  const sums=await Promise.all(names.filter(name=>name!=="SHA256SUMS.txt").map(async name=>`${sha256(await readFile(join(output,name)))}  ${name}`));
  assert.deepEqual((await readFile(join(output,"SHA256SUMS.txt"),"utf8")).trim().split("\n").sort(),sums.sort());
  const receipt=join(root,"release-receipt.json");
  const assets=await Promise.all(names.map(async name=>({name,size:(await stat(join(output,name))).size,digest:`sha256:${sha256(await readFile(join(output,name)))}`})));
  const valid={tagName:"v0.1.0",isDraft:true,assets};
  const write=async value=>writeFile(receipt,JSON.stringify(value));
  const verify=()=>verifyUnsignedReleaseReceipt(root,"v0.1.0",output,receipt);
  await write(valid);
  execFileSync(process.execPath,[cliPath,"receipt-unsigned","v0.1.0",output,receipt],{cwd:root});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",output,receipt),/incomplete/);
  await assert.rejects(verifyMacReleaseReceipt(root,"v0.1.0",output,receipt),/incomplete/);
  await write({...valid,isDraft:false}); await assert.rejects(verify(),/draft/);
  await write({...valid,tagName:"v0.1.1"}); await assert.rejects(verify(),/remote tag/);
  await write({...valid,assets:assets.slice(1)}); await assert.rejects(verify(),/incomplete/);
  await write({...valid,assets:assets.map((asset,i)=>i===0?{...asset,size:asset.size+1}:asset)}); await assert.rejects(verify(),/size mismatch/);
  await write({...valid,assets:assets.map((asset,i)=>i===0?{...asset,digest:"sha256:"+"0".repeat(64)}:asset)}); await assert.rejects(verify(),/digest mismatch/);
  await write({...valid,assets:assets.map((asset,i)=>i===0?{name:asset.name,size:asset.size}:asset)}); await assert.rejects(verify(),/digest mismatch/);
});

test("unsigned release rejects signed/CI artifacts, wrong platforms, missing/empty signatures, and altered bytes",async t=>{
  const root=await fixture(t),target="x86_64-pc-windows-msvc",output=await stageFullRelease(root,"release-unsigned");
  const msi="todo-list-0.1.0-windows-x64-unsigned.msi",signature=msi+".sig";
  const verify=()=>verifyUnsignedPackages(root,"v0.1.0",output);
  const original=await readFile(join(output,msi));
  await writeFile(join(output,msi),"changed"); await assert.rejects(verify(),/Digest mismatch/);
  await writeFile(join(output,msi),original);
  const sig=await readFile(join(output,signature));
  await rm(join(output,signature)); await assert.rejects(verify(),/package list/);
  await writeFile(join(output,signature)," ");
  const digestFile=join(output,signature+".sha256"),digest=await readFile(digestFile);
  await writeFile(digestFile,`${sha256(Buffer.from(" "))}  ${signature}\n`); await assert.rejects(verify(),/Missing updater signature/);
  await writeFile(join(output,signature),sig); await writeFile(digestFile,digest);
  await writeFile(join(output,"todo-list-0.1.0-windows-x64-UNSIGNED.msi"),"ci artifact"); await assert.rejects(verify(),/package list/);
  await rm(join(output,"todo-list-0.1.0-windows-x64-UNSIGNED.msi"));
  await writeFile(join(output,"todo-list-0.1.0-windows-x64-signed.msi"),"signed artifact"); await assert.rejects(verify(),/package list/);
  await rm(join(output,"todo-list-0.1.0-windows-x64-signed.msi"));
  await assert.rejects(verifyUnsignedPackages(root,"v0.1.1",output),/Tag/);
  await assert.rejects(stagePackages(root,"release-unsigned","universal-apple-darwin",join(root,"not-windows")),/mode\/target/);
  const sigPath=join(root,"src-tauri","target",target,"release","bundle","msi","测试_0.1.0_x64.msi.sig");
  await rm(sigPath); await assert.rejects(stagePackages(root,"release-unsigned",target,join(root,"missing-source-sig")));
  await writeFile(sigPath," "); await assert.rejects(stagePackages(root,"release-unsigned",target,join(root,"empty-source-sig")),/Missing or invalid updater signature/);
  assert(!(await readdir(output)).includes("latest.json"));
});

test("unsigned release notes disclose Windows Authenticode status without changing previous release notes",async t=>{
  const root=await fixture(t),body=await releaseBody(root,"v0.1.0","desktop-unsigned","a".repeat(40));
  assert.match(body,/windows-x64-unsigned-setup\.exe/);
  assert.match(body,/windows-x64-unsigned\.msi/);
  assert.doesNotMatch(body,/windows-x64-signed/);
  assert.match(body,/未做 Authenticode 代码签名/);
  assert.match(body,/可能阻止安装/);
  assert.match(body,/Mac 已签名、公证/);
  assert.match(body,/双端更新包均通过 Tauri 签名\/版本校验/);
  assert.match(body,/手动下载本次对应安装包升级一次/);
});

test("tagged release freezes selected Windows signing policy and never supplies Authenticode secrets to unsigned packaging",async()=>{
  const workflow=await releaseWorkflow("release.yml");
  assert.match(workflow,/tags: \['v\*'\]/);
  assert.match(workflow,/environment: desktop-mac-signing/);
  assert.match(workflow,/WINDOWS_SIGNING_MODE: \${{ vars\.DESKTOP_WINDOWS_SIGNING_MODE \|\| 'unsigned' }}/);
  assert.match(workflow,/windows_signing_mode: \${{ steps\.version\.outputs\.windows_signing_mode }}/);
  assert.match(workflow,/windows-signing-mode "\$WINDOWS_SIGNING_MODE"/);
  assert.equal((workflow.match(/vars\.DESKTOP_WINDOWS_SIGNING_MODE/g)||[]).length,1);
  for(const name of ["Check Windows signing configuration","Authenticode-sign Windows installers"]){
    const step=workflow.split(`- name: ${name}\n`)[1].split("\n      - ")[0];
    assert.match(step,/runner\.os == 'Windows' && needs\.preflight\.outputs\.windows_signing_mode == 'signed'/);
  }
  const unsigned=workflow.split("- name: Package unsigned Windows installers with Tauri updater signatures\n")[1].split("\n      - ")[0];
  assert.match(unsigned,/windows_signing_mode == 'unsigned'/);
  assert.doesNotMatch(unsigned,/WINDOWS_CERTIFICATE|WINDOWS_TIMESTAMP_URL/);
  assert.match(unsigned,/TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(unsigned,/-SigningMode unsigned/);
  assert.match(workflow,/stage "\$mode" "\$TARGET" packages/);
  assert.match(workflow,/--test updater_release_signature verified_release_artifacts -- --ignored/);
  assert.match(workflow,/pattern: release-product-\*-\${{ needs\.preflight\.outputs\.windows_signing_mode }}-\${{ github\.run_attempt }}/);
  assert.match(workflow,/verify-unsigned "\$TAG" packages/);
  assert.match(workflow,/receipt-unsigned "\$TAG" packages/);
  assert.match(workflow,/assets: \[\.assets\[\] \| \{name, size, digest}\]/);
  const script=await readFile("scripts/package-windows-release.ps1","utf8");
  assert.match(script,/ValidateSet\('signed', 'unsigned'\)/);
  assert.match(script,/node scripts\/build-windows\.mjs release-unsigned \$updaterConfig/);
  assert.match(script,/\$signature\.Status -ne 'NotSigned'/);
  assert.match(script,/Assert-ReleaseSignature \$embedded\[0\]\.FullName/);
  assert.match(script,/Assert-ReleaseSignature \$nsis\[0\]\.FullName/);
  assert.match(script,/Assert-ReleaseSignature \$msi\[0\]\.FullName/);
  assert.match(script,/\$signature\.Status -ne 'Valid'/);
  assert.match(script,/\$signature\.SignerCertificate\.Thumbprint -ne \$thumbprint/);
  assert.match(script,/!\$signature\.TimeStamperCertificate/);
});

test("release workflows reuse one protected environment with separate entry and platform scopes",async()=>{
  const [workflow,mac,ci]=await Promise.all(["release.yml","mac-signing-verification.yml","ci.yml"].map(releaseWorkflow));
  const [preflight,afterPreflight]=workflow.split("\n  sign:\n");
  const [sign,draft]=afterPreflight.split("\n  draft-release:\n");
  assert.match(preflight,/DESKTOP_RELEASE_ENABLED/);
  assert.match(preflight,/bash scripts\/verify-release-ref\.sh "\$RELEASE_TAG" "\$COMMIT"/);
  assert.doesNotMatch(preflight,/secrets\.|environment:/);
  assert.match(sign,/needs: preflight\n    #.*\n    environment: desktop-mac-signing\n/);
  assert.equal((workflow.match(/\n    environment:/g)||[]).length,1);
  const recheck=sign.indexOf('bash scripts/verify-release-ref.sh "$RELEASE_TAG" "$COMMIT"');
  assert(recheck>=0 && recheck<sign.indexOf("secrets."));
  assert.match(sign,/COMMIT: \$\{\{ needs\.preflight\.outputs\.commit \}\}/);
  const secretSteps=sign.split("\n      - ").filter(step=>step.includes("secrets."));
  for(const step of secretSteps.filter(step=>step.includes("APPLE_"))){
    assert.match(step,/if: runner\.os == 'macOS'/);
    assert.doesNotMatch(step,/WINDOWS_CERTIFICATE/);
  }
  for(const step of secretSteps.filter(step=>step.includes("runner.os == 'Windows'"))){
    assert.doesNotMatch(step,/APPLE_/);
  }
  assert.match(draft,/bash scripts\/verify-release-ref\.sh "\$RELEASE_TAG" "\$COMMIT"/);
  assert(draft.indexOf('bash scripts/verify-release-ref.sh "$RELEASE_TAG" "$COMMIT"')<draft.indexOf("gh release create"));
  assert.doesNotMatch(draft,/secrets\.|environment:/);
  assert.match(mac,/environment: desktop-mac-signing/);
  assert.match(mac,/test "\$GITHUB_REF" = refs\/heads\/main/);
  assert.match(mac,/DESKTOP_MAC_SIGNING_ENABLED/);
  assert.doesNotMatch(mac,/DESKTOP_RELEASE_ENABLED/);
  assert.doesNotMatch(ci,/environment: desktop-mac-signing|TAURI_SIGNING_PRIVATE_KEY|APPLE_CERTIFICATE/);
});

test("release ref guard accepts precise tag pushes and rejects main or tag drift at any boundary",async t=>{
  const root=await mkdtemp(join(tmpdir(),"todo-release-ref-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const work=join(root,"work");
  const remote=join(root,"origin.git");
  const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(root,"empty-gitconfig")};
  const git=(cwd,...args)=>execFileSync("git",args,{cwd,env:gitEnv,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git(root,"init","--bare",remote);
  git(root,"init","--initial-branch=main",work);
  git(work,"config","user.name","Synthetic Release Fixture");
  git(work,"config","user.email","fixture@example.invalid");
  git(work,"commit","--allow-empty","-m","frozen candidate");
  const commit=git(work,"rev-parse","HEAD");
  const tag="v0.4.1";
  const annotated="v0.4.2";
  git(work,"tag",tag);
  git(work,"tag","-a",annotated,"-m","test annotated tag");
  git(work,"remote","add","origin",remote);
  git(work,"push","origin","main","refs/tags/"+tag,"refs/tags/"+annotated);
  const script=fileURLToPath(new URL("../scripts/verify-release-ref.sh",import.meta.url));
  const run=(tagName=tag,sha=commit,env={})=>spawnSync("bash",[script,tagName,sha],{
    cwd:work,encoding:"utf8",env:{...gitEnv,GITHUB_EVENT_NAME:"push",GITHUB_REF_TYPE:"tag",GITHUB_REF:"refs/tags/"+tagName,...env},
  });
  const accepts=result=>assert.equal(result.status,0,result.stderr+result.stdout);
  const rejects=result=>assert.notEqual(result.status,0,result.stderr+result.stdout);
  accepts(run());
  accepts(run(annotated));
  rejects(run(tag,commit,{GITHUB_EVENT_NAME:"workflow_dispatch"}));
  rejects(run(tag,commit,{GITHUB_REF_TYPE:"branch",GITHUB_REF:"refs/heads/main"}));
  rejects(run(tag,commit,{GITHUB_REF:"refs/tags/v0.9.0"}));
  rejects(run("v01.4.1"));
  rejects(run("v0.4.3"));
  rejects(run(tag,"not-a-commit"));
  git(work,"commit","--allow-empty","-m","new main");
  const newer=git(work,"rev-parse","HEAD");
  rejects(run());
  git(work,"push","origin","main");
  git(work,"checkout","--detach",commit);
  rejects(run()); // main advanced during approval
  git(remote,"update-ref","refs/heads/main",commit,newer);
  accepts(run());
  git(remote,"update-ref","refs/tags/"+tag,newer,commit);
  rejects(run()); // tag moved after approval
  git(remote,"update-ref","-d","refs/tags/"+tag);
  rejects(run()); // tag deleted; main still unchanged
  accepts(run(annotated));
});

test("Chinese product retains its identity with a single matching WiX locale",async()=>{
 const config=JSON.parse(await readFile("src-tauri/tauri.conf.json","utf8"));
 assert.equal(config.productName,"待办清单");
 assert.equal(config.identifier,"wang.xjccc.todolist");
 assert.equal(config.bundle.windows.wix.language,"zh-CN");
});

// No real credentials are inherited by these subprocesses; the EC key is an
// ephemeral fixture and signing/notarization commands are never sent to Apple.
const signingFixture = {
  APPLE_CERTIFICATE:"synthetic-certificate",
  APPLE_CERTIFICATE_PASSWORD:"synthetic-certificate-password",
  APPLE_SIGNING_IDENTITY:"Developer ID Application: Synthetic Fixture (TEST)",
};
const appleIdFixture = {
  APPLE_ID:"synthetic-id@example.invalid",
  APPLE_PASSWORD:"synthetic-app-password",
  APPLE_TEAM_ID:"synthetic-team",
};
function apiFixture(){
  return {
    APPLE_API_ISSUER:"synthetic-issuer",
    APPLE_API_KEY:"synthetic-key-id",
    APPLE_API_KEY_P8:generateKeyPairSync("ec",{
      namedCurve:"prime256v1",privateKeyEncoding:{type:"pkcs8",format:"pem"},
    }).privateKey,
  };
}
function runMacShell(args, credentials, cwd=process.cwd()){
  const result=spawnSync("bash",args,{cwd,encoding:"utf8",env:{PATH:process.env.PATH,...signingFixture,...credentials}});
  assert.ifError(result.error);
  return result;
}

test("Mac auth precheck requires a complete credential family and keeps tracing free of values",()=>{
  const api=apiFixture();
  const check=credentials=>runMacShell(["-x","scripts/macos-notarization-auth.sh"],credentials);
  for(const credentials of [api,appleIdFixture,{...appleIdFixture,...api}]){
    const result=check(credentials);
    assert.equal(result.status,0);
    assert.equal(result.stdout,"");
    for(const value of Object.values({...signingFixture,...credentials})){
      assert(!result.stderr.includes(value),"Precheck trace contained a fixture credential");
    }
  }
  for(const name of Object.keys(api)){
    const result=check({...appleIdFixture,...api,[name]:""});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,new RegExp(`Missing required macOS signing setting ${name}`));
  }
  assert.notEqual(check({}).status,0);
  assert.notEqual(check({...appleIdFixture,APPLE_TEAM_ID:""}).status,0);
  assert.match(check({...api,APPLE_SIGNING_IDENTITY:"Apple Distribution: Wrong"}).stderr,/Developer ID Application identity is required/);
  assert.match(check({...api,APPLE_CERTIFICATE:""}).stderr,/Missing required macOS signing setting APPLE_CERTIFICATE/);
});

test("Mac auth prepares exclusive Tauri environments and explicit notarytool arguments without fallback",async t=>{
  const root=await mkdtemp(join(tmpdir(),"todo-notary-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const api=apiFixture();
  for(const [mode,credentials] of [["api",{...appleIdFixture,...api}],["apple-id",appleIdFixture]]){
    const work=join(root,mode),capture=join(work,"args");
    await mkdir(work);
    const result=runMacShell(["-c",`
      set -euo pipefail
      source scripts/macos-notarization-auth.sh
      mode=$(macos_notarization_mode)
      test "$mode" = "$EXPECTED_MODE"
      prepare_macos_notarization_auth "$mode" "$TEST_WORK"
      if [ "$mode" = api ]; then
        test -z "\${APPLE_ID+x}\${APPLE_PASSWORD+x}\${APPLE_TEAM_ID+x}\${APPLE_API_KEY_P8+x}"
        test "$APPLE_API_KEY_PATH" = "$TEST_WORK/AuthKey.p8"
      else
        test -z "\${APPLE_API_ISSUER+x}\${APPLE_API_KEY+x}\${APPLE_API_KEY_P8+x}\${APPLE_API_KEY_PATH+x}"
      fi
      xcrun() { printf '%s\\0' "$@" >> "$TEST_CAPTURE"; return 42; }
      submit_macos_notarization "$mode" /synthetic.dmg
    `],{...credentials,EXPECTED_MODE:mode,TEST_WORK:work,TEST_CAPTURE:capture});
    assert.equal(result.status,42,result.stderr);
    const args=(await readFile(capture,"utf8")).split("\0").slice(0,-1);
    const auth=mode==="api"?["--key",join(work,"AuthKey.p8"),"--key-id",api.APPLE_API_KEY,"--issuer",api.APPLE_API_ISSUER]:["--apple-id",appleIdFixture.APPLE_ID,"--password",appleIdFixture.APPLE_PASSWORD,"--team-id",appleIdFixture.APPLE_TEAM_ID];
    assert.deepEqual(args,["notarytool","submit","/synthetic.dmg",...auth,"--wait","--timeout","30m","--output-format","json"]);
    if(mode==="api"){
      const file=join(work,"AuthKey.p8");
      assert.equal(await readFile(file,"utf8"),api.APPLE_API_KEY_P8);
      assert.equal((await stat(file)).mode&0o777,0o600);
    }else assert.deepEqual(await readdir(work),["args"]);
  }
});

test("Mac package removes temporary p8 after build failure and rejects malformed API keys before signing",async t=>{
  const root=await mkdtemp(join(tmpdir(),"todo-notary-package-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const runner=join(root,"runner"),bin=join(root,"bin"),marker=join(root,"build-called");
  await mkdir(runner); await mkdir(bin);
  const stubs={
    security:`if [ "$1" = find-identity ]; then printf '%s\\n' "$APPLE_SIGNING_IDENTITY"; fi`,
    base64:"cat",
    hdiutil:"exit 0",
    node:"exit 0",
    codesign:"exit 99",
    xcrun:"exit 99",
    pnpm:`
      set -eu
      test -z "\${APPLE_API_KEY_P8+x}\${APPLE_ID+x}\${APPLE_PASSWORD+x}\${APPLE_TEAM_ID+x}"
      test -f "$APPLE_API_KEY_PATH"
      "$FIXTURE_NODE" -e 'if ((require("fs").statSync(process.env.APPLE_API_KEY_PATH).mode & 0o777) !== 0o600) process.exit(2)'
      printf '%s' reached > "$TEST_MARKER"
      exit 57`,
  };
  for(const [name,body] of Object.entries(stubs)) await writeFile(join(bin,name),`#!/bin/bash\n${body}\n`,{mode:0o700});
  const env={...appleIdFixture,...apiFixture(),PATH:`${bin}${delimiter}${process.env.PATH}`,RUNNER_TEMP:runner,FIXTURE_NODE:process.execPath,TEST_MARKER:marker};
  const run=credentials=>runMacShell(["scripts/package-macos-release.sh"],credentials);
  const failure=run(env);
  assert.equal(failure.status,57,failure.stderr);
  assert.equal(await readFile(marker,"utf8"),"reached");
  assert.deepEqual(await readdir(runner),[],"Temporary signing work directory survived build failure");
  await rm(marker);
  const invalid=run({...env,APPLE_API_KEY_P8:"synthetic-invalid-key"});
  assert.notEqual(invalid.status,0);
  assert.match(invalid.stderr,/must contain a valid unencrypted private key/);
  assert(!invalid.stderr.includes("synthetic-invalid-key"));
  await assert.rejects(readFile(marker),/ENOENT/);
  assert.deepEqual(await readdir(runner),[],"Temporary signing work directory survived malformed API key");
});

test("Mac signed packaging requests app and DMG and fails closed on incomplete Tauri outputs before notarizing the outer installer",async t=>{
  const root=await mkdtemp(join(tmpdir(),"todo-mac-bundle-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const bin=join(root,"bin");
  await mkdir(bin);
  const sourceScripts=join(process.cwd(),"scripts");
  const stubs={
    security:`if [ "$1" = find-identity ]; then printf '%s\\n' "$APPLE_SIGNING_IDENTITY"; fi`,
    base64:"cat",
    hdiutil:"exit 0",
    node:"exit 0",
    codesign:`printf '%s\\0' "$@" > "$TEST_CODESIGN"; exit 61`,
    xcrun:`printf '%s\\0' "$@" > "$TEST_XCRUN"; exit 99`,
    pnpm:`
      set -eu
      printf '%s\\0' "$@" > "$TEST_ARGV"
      bundle=src-tauri/target/universal-apple-darwin/release/bundle
      app="$bundle/macos/Synthetic Fixture.app"
      dmg="$bundle/dmg/Synthetic Fixture.dmg"
      archive="$bundle/macos/Synthetic Fixture.app.tar.gz"
      mkdir -p "$bundle/macos" "$bundle/dmg"
      printf dmg > "$dmg"
      # Reproduce the original dmg-only bundle outcome: Tauri removes
      # the intermediary app and doesn't generate an updater archive.
      if [ "$TEST_SCENARIO" = dmg-only ]; then exit 0; fi
      mkdir "$app"
      printf archive > "$archive"
      printf signature > "$archive.sig"
      case "$TEST_SCENARIO" in
        missing-dmg) rm "$dmg" ;;
        duplicate-app) mkdir "$bundle/macos/Second.app" ;;
        duplicate-dmg) cp "$dmg" "$bundle/dmg/Second.dmg" ;;
        missing-archive) rm "$archive" ;;
        duplicate-archive) cp "$archive" "$bundle/macos/Second.app.tar.gz" ;;
        missing-signature) rm "$archive.sig" ;;
        empty-signature) : > "$archive.sig" ;;
        empty-dmg) : > "$dmg" ;;
        empty-archive) : > "$archive" ;;
        wrong-app-type) rmdir "$app"; touch "$app" ;;
      esac`,
  };
  for(const [name,body] of Object.entries(stubs)) await writeFile(join(bin,name),`#!/bin/bash\n${body}\n`,{mode:0o700});
  const credentials={...appleIdFixture,...apiFixture(),PATH:`${bin}${delimiter}${process.env.PATH}`};
  const scenarios=[
    ["complete",null],
    ["dmg-only",/Expected exactly one retained macOS \.app bundle; found 0/],
    ["duplicate-app",/Expected exactly one retained macOS \.app bundle; found 2/],
    ["missing-dmg",/Expected exactly one macOS \.dmg installer; found 0/],
    ["duplicate-dmg",/Expected exactly one macOS \.dmg installer; found 2/],
    ["missing-archive",/Expected exactly one macOS \.app\.tar\.gz updater archive; found 0/],
    ["duplicate-archive",/Expected exactly one macOS \.app\.tar\.gz updater archive; found 2/],
    ["missing-signature",/Expected nonempty macOS updater signature file/],
    ["empty-signature",/Expected nonempty macOS updater signature file/],
    ["empty-dmg",/Expected nonempty macOS \.dmg installer file/],
    ["empty-archive",/Expected nonempty macOS updater archive file/],
    ["wrong-app-type",/Expected macOS \.app bundle directory/],
  ];
  for(const [scenario,failure] of scenarios){
    const cwd=join(root,scenario),runner=join(cwd,"runner"),argv=join(cwd,"argv"),codesign=join(cwd,"codesign-called"),xcrun=join(cwd,"xcrun-called");
    await mkdir(join(cwd,"scripts"),{recursive:true});
    await mkdir(runner);
    for(const name of ["package-macos-release.sh","macos-notarization-auth.sh"]){
      await copyFile(join(sourceScripts,name),join(cwd,"scripts",name));
    }
    const result=runMacShell(["scripts/package-macos-release.sh"],{
      ...credentials,RUNNER_TEMP:runner,TEST_SCENARIO:scenario,TEST_ARGV:argv,TEST_CODESIGN:codesign,TEST_XCRUN:xcrun,
    },cwd);
    const args=(await readFile(argv,"utf8")).split("\0").slice(0,-1);
    assert.deepEqual(args.slice(0,8),["tauri","build","--ci","--target","universal-apple-darwin","--bundles","app,dmg","--config"]);
    assert(args[8].startsWith(runner));
    assert.deepEqual(args.slice(9),["--","--locked"]);
    assert.deepEqual(await readdir(runner),[],`${scenario}: temporary signing work survived failure`);
    await assert.rejects(readFile(xcrun),/ENOENT/);
    if(failure){
      assert.equal(result.status,1,`${scenario}: ${result.stderr}`);
      assert.match(result.stderr,failure,scenario);
      assert(!result.stderr.includes("unbound variable"));
      await assert.rejects(readFile(codesign),/ENOENT/);
    }else{
      // A complete fixture reaches the genuine first signature-verification
      // command; this stub fails deliberately instead of invoking Apple tools.
      assert.equal(result.status,61,result.stderr);
      assert.deepEqual((await readFile(codesign,"utf8")).split("\0").slice(0,-1),[
        "--verify","--deep","--strict","src-tauri/target/universal-apple-darwin/release/bundle/macos/Synthetic Fixture.app",
      ]);
    }
  }
});

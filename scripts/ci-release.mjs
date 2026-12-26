/** Deterministic package/version contract, shared by CI and tagged release. */
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, copyFile, writeFile, stat, lstat } from "node:fs/promises";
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
  assert(["ci","release","release-unsigned"].includes(mode),"Unexpected package mode");
  assert(mode === "ci" ? target !== "universal-apple-darwin" : mode === "release-unsigned" ? target === "x86_64-pc-windows-msvc" : target !== "aarch64-apple-darwin","Unexpected package mode/target pair");
  const { slug,bundles } = targets[target];
  const label = mode === "release-unsigned" ? "-unsigned" : mode === "release" ? (slug.startsWith("macos") ? "-notarized" : "-signed") : (slug.startsWith("macos") ? "-ADHOC-UNNOTARIZED" : "-UNSIGNED");
  const selected=mode==="release"&&target==="universal-apple-darwin"?[...bundles,["macos",".app.tar.gz"]]:bundles;
  return selected.map(([kind,ext]) => ({kind,ext,updater:mode!=="ci"&&ext!==".dmg",name:`todo-list-${version}-${slug}${label}${kind === "nsis" ? "-setup" : ""}${ext}` }));
}
function releaseNames(version, target, mode="release"){
  return fileNames(version,mode,target).flatMap(f=>f.updater?[f.name,f.name+".sig"]:[f.name]).sort();
}
function macReleaseContract(version){
  const updateArchive=`todo-list-${version}-macos-universal-notarized.app.tar.gz`;
  return {
    names:releaseNames(version,"universal-apple-darwin"),
    platformFiles:{"darwin-aarch64":updateArchive,"darwin-x86_64":updateArchive},
  };
}
export function windowsSigningMode(mode){
  assert(["signed","unsigned"].includes(mode),"Windows release signing mode must be signed or unsigned");
  return mode;
}
function windowsReleaseContract(version,signing){
  windowsSigningMode(signing);
  const mode=signing==="unsigned"?"release-unsigned":"release";
  const files=fileNames(version,mode,"x86_64-pc-windows-msvc");
  return {
    names:releaseNames(version,"x86_64-pc-windows-msvc",mode),
    platformFiles:{
      "windows-x86_64-nsis":files.find(file=>file.kind==="nsis").name,
      "windows-x86_64-msi":files.find(file=>file.kind==="msi").name,
    },
  };
}
function fullReleaseContract(version,signing="signed"){
  const mac=macReleaseContract(version);
  const windows=windowsReleaseContract(version,signing);
  return {
    names:mac.names.concat(windows.names).sort(),
    platformFiles:{...mac.platformFiles,...windows.platformFiles},
  };
}
// Existing clients require a Mac universal archive in every stable manifest.
const windowsDraftContract = signing => version => ({
  ...windowsReleaseContract(version, signing),
  manualOnly: true,
});
const unsignedReleaseContract = version => fullReleaseContract(version,"unsigned");
export async function releaseNotes(root,tag){
  assert(typeof tag==="string","An explicit stable release tag is required");
  const version=await projectVersion(root,tag);
  const path=join(root,"docs","release-notes",`v${version}.md`);
  const entry=await lstat(path).catch(error=>{
    if(error.code==="ENOENT")throw new Error(`Missing release notes: docs/release-notes/v${version}.md`);
    throw error;
  });
  assert(entry.isFile(),"Release notes must be a regular file");
  const notes=(await readFile(path,"utf8")).trim();
  const [heading,...body]=notes.split(/\r?\n/);
  assert(heading===`# v${version}`||heading.startsWith(`# v${version} · `),"Release notes heading must match the exact version");
  const content=body.join("\n").trim();
  assert(content.length>0&&Array.from(notes).length<=4000&&!notes.includes("\0"),"Invalid release notes content or length");
  assert(!/^# [^\r\n]+$/m.test(content),"Release notes must describe only one version");
  return notes;
}

function windowsInstallInstructions(version,unsigned){
  const {platformFiles}=windowsReleaseContract(version,unsigned?"unsigned":"signed");
  return "- **Windows（x64）**：下载 `"+platformFiles["windows-x86_64-nsis"]+"`（NSIS 安装程序）或 `"+platformFiles["windows-x86_64-msi"]+"`（MSI 安装包）。";
}

/** The version file describes features; installation instructions reflect only
 * the release asset contract selected by this workflow, not inferred platforms. */
export async function releaseBody(root,tag,mode,commit){
  assert(["macos","desktop","desktop-unsigned","windows","windows-unsigned"].includes(mode),"Unexpected release notes platform");
  assert(typeof commit==="string"&&/^[0-9a-f]{40}$/.test(commit),"Release notes require the verified commit SHA");
  const version=await projectVersion(root,tag);
  const notes=await releaseNotes(root,tag);
  const unsigned=mode.endsWith("-unsigned");
  const unsignedWarning="- Windows 安装包和内含程序未做 Authenticode 代码签名；Windows 可能显示未知发布者警告，系统或组织策略也可能阻止安装。";
  const buildLink=`- 构建提交：[${commit.slice(0,7)}](https://github.com/xjccc/todo-list/commit/${commit})`;
  if(mode==="windows"||mode==="windows-unsigned"){
    return [notes,"","## 下载与安装",
      `- 预发布版本 \`${tag}-windows\` 仅供手动下载安装，不会推送应用内更新。`,
      windowsInstallInstructions(version,unsigned),
      "","## 校验与兼容性",
      unsigned?unsignedWarning:"- Windows 安装包和内含程序已通过 Authenticode 签名校验。",
      "- 两个安装包均已通过 Tauri 签名和版本校验。请使用 `SHA256SUMS.txt` 校验下载文件。",
      "- 公开前须由管理员完成实际安装与升级验收。",
      buildLink,
    ].join("\n");
  }
  const dmg=fileNames(version,"release","universal-apple-darwin").find(file=>file.ext===".dmg").name;
  const install=[
    "## 下载与安装",
    "- **macOS（Apple Silicon / Intel）**：在下方 Assets 下载 `"+dmg+"`，打开 DMG 后将待办清单拖入应用程序。",
  ];
  if(mode!=="macos"){
    install.push(windowsInstallInstructions(version,unsigned));
  }else{
    install.push("- 本次仅提供 Mac 正式安装包，Windows 安装包不在本发行资产中。");
  }
  install.push("- `.app.tar.gz`、`.sig` 与 `latest.json` 用于可信应用内更新；普通用户下载对应的安装包即可。");
  return [notes,"",...install,"","## 校验与兼容性",
    mode==="desktop-unsigned"
      ? unsignedWarning+"Mac 已签名、公证；双端更新包均通过 Tauri 签名/版本校验。"
      : "- 安装包已通过对应平台的正式签名校验；Mac 安装包已通过公证及更新包签名版本校验。",
    ...(mode==="desktop-unsigned"?["- v0.4.0 及不识别 unsigned 更新地址的旧客户端需先备份并手动下载本次对应安装包升级一次；新版支持两种 Windows 发行模式。"]:[]),
    "- `SHA256SUMS.txt` 可用于校验下载文件完整性；不同平台的更新包不可混用。",
    "- 公开前须由管理员完成实际安装与升级验收；通过 CI、签名、公证并不替代真机体验。",
    buildLink,
  ].join("\n");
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
  const {names:expected,platformFiles,manualOnly}=releaseContract(version);
  const entries = await readdir(output,{withFileTypes:true});
  assert(entries.every(f=>f.isFile()),"Package staging must contain regular files only");
  assert.deepEqual(entries.map(f=>f.name).sort(),expected.flatMap(name=>[name,name+".sha256"]).sort(),"Release package list must match selected installers, update archive, signatures, and digests");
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
  const notes=await releaseNotes(root,tag);
  if(!manualOnly){
    const manifest={version,notes,pub_date:new Date().toISOString(),platforms};
    const manifestPath=join(output,"latest.json");
    await writeFile(manifestPath,JSON.stringify(manifest,null,2)+"\n",{flag:"wx"});
    sums+=`${await digest(manifestPath)}  latest.json\n`;
  }
  await writeFile(join(output,"SHA256SUMS.txt"),sums,{flag:"wx"});
}
export async function verifyPackages(root, tag, output) {
  return verifyReleasePackages(root,tag,output,fullReleaseContract);
}
export async function verifyUnsignedPackages(root, tag, output) {
  return verifyReleasePackages(root,tag,output,unsignedReleaseContract);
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
  const {names,manualOnly}=releaseContract(version);
  const expected=names.concat(manualOnly?[]:["latest.json"],"SHA256SUMS.txt").sort();
  const receipt=JSON.parse(await readFile(receiptPath,"utf8"));
  assert.equal(receipt.tagName,manualOnly?tag+"-windows":tag,"Unexpected remote tag");
  assert.equal(receipt.isDraft,true,"Release must remain a draft");
  if(manualOnly)assert.equal(receipt.isPrerelease,true,"Windows-only draft must remain a prerelease");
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
export async function verifyUnsignedReleaseReceipt(root, tag, output, receiptPath) {
  return verifyReceipt(root,tag,output,receiptPath,unsignedReleaseContract,verifyRequiredAssetDigest);
}
export async function verifyMacReleaseReceipt(root, tag, output, receiptPath) {
  return verifyReceipt(root,tag,output,receiptPath,macReleaseContract,verifyRequiredAssetDigest);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, modeOrTag, targetOrOutput, output, signing] = process.argv;
  const root = process.cwd();
  if (action === "version") console.log(await projectVersion(root,modeOrTag));
  else if(action==="windows-signing-mode") console.log(windowsSigningMode(modeOrTag));
  else if(action==="notes") console.log(await releaseNotes(root,modeOrTag));
  else if(action==="body") console.log(await releaseBody(root,modeOrTag,targetOrOutput,output));
  else if (action === "stage") await stagePackages(root,modeOrTag,targetOrOutput,resolve(output));
  else if (action === "verify") await verifyPackages(root,modeOrTag,resolve(targetOrOutput));
  else if (action === "verify-unsigned") await verifyUnsignedPackages(root,modeOrTag,resolve(targetOrOutput));
  else if (action === "receipt-unsigned") await verifyUnsignedReleaseReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output));
  else if (action === "receipt") await verifyReleaseReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output));
  else if (action === "verify-macos") await verifyMacPackages(root,modeOrTag,resolve(targetOrOutput));
  else if (action === "receipt-macos") await verifyMacReleaseReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output));
  else if (action === "verify-windows") await verifyReleasePackages(root,modeOrTag,resolve(targetOrOutput),windowsDraftContract(output));
  else if (action === "receipt-windows") await verifyReceipt(root,modeOrTag,resolve(targetOrOutput),resolve(output),windowsDraftContract(signing),verifyRequiredAssetDigest);
  else throw new Error("Usage: ci-release.mjs version [vX.Y.Z] | notes vX.Y.Z | windows-signing-mode signed/unsigned | body vX.Y.Z macos/desktop/desktop-unsigned/windows/windows-unsigned commit | stage ci/release/release-unsigned target output | verify/verify-unsigned/verify-macos vX.Y.Z output | receipt/receipt-unsigned/receipt-macos vX.Y.Z output receipt.json | verify-windows vX.Y.Z output signed/unsigned | receipt-windows vX.Y.Z output receipt.json signed/unsigned");
}

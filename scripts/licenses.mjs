import {
  readFile,
  mkdir,
  readdir,
  copyFile,
  writeFile,
  cp,
  rm,
} from "node:fs/promises";
import path from "node:path";
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
const index = [];
await mkdir("public/licenses", {recursive:true});
for(const dir of await readdir("public/licenses")) if(!["rust","vendor"].includes(dir)) await rm(`public/licenses/${dir}`,{recursive:true,force:true});
await mkdir("public/licenses", { recursive: true });
for (const [dir, entry] of Object.entries(lock.packages)) {
  if (!dir || entry.dev) continue;
  let pkg;
  try {
    pkg = JSON.parse(await readFile(`${dir}/package.json`, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") continue;
    throw e;
  }
  const name = pkg.name.replaceAll("/", "__");
  const dest = `public/licenses/${name}@${pkg.version}`;
  await mkdir(dest, { recursive: true });
  let found = false;
  for (const file of await readdir(dir)) {
    if (/^(license|licence|copying|notice)(\.|$)/i.test(file)) {
      try {
        await copyFile(path.join(dir, file), `${dest}/${file}`);
        found = true;
      } catch {}
    }
  }
  if (!found && pkg.name.startsWith("onnxruntime-")) {
    await cp("licenses/vendor/onnxruntime", dest, { recursive: true });
    found = true;
  }
  if (!found && pkg.name.startsWith("@tesseract.js-data/")) {
    await cp("licenses/vendor/tesseract-data", dest, { recursive: true });
    found = true;
  }
  index.push({
    name: pkg.name,
    version: pkg.version,
    license: pkg.license ?? entry.license ?? "See upstream",
    repository: pkg.repository ?? null,
    includedLicenseText: found,
  });
}
await writeFile("public/licenses/index.json", JSON.stringify(index, null, 2));
await cp("licenses/vendor", "public/licenses/vendor", { recursive: true });

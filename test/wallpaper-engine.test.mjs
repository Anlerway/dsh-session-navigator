/**
 * The local Wallpaper Engine library: what a scene or web project is allowed to hand to the live renderer.
 * A temporary install root keeps the test independent of the application on this machine.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createWallpaperEngine } from "../src/host/wallpaper-engine.js";

test("resolveLive picks the installed scene bundle over the authoring source named in project.json", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "se-engine-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "steamapps", "common", "wallpaper_engine");
  const workshop = join(base, "steamapps", "workshop", "content", "431960");
  await mkdir(root, { recursive: true });
  await mkdir(workshop, { recursive: true });
  await writeFile(join(root, "config.json"), "{}");
  /** @param {string} folder @param {Record<string, string>} project @param {string[]} files */
  const project = async (folder, fields, files) => {
    const dir = join(workshop, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "project.json"), JSON.stringify(fields));
    await writeFile(join(dir, "preview.png"), Buffer.from("poster"));
    for (const name of files) await writeFile(join(dir, name), "payload");
  };
  await project("packed", { title: "Packed", type: "scene", file: "scene.json", preview: "preview.png" }, ["scene.pkg"]);
  await project("loose", { title: "Loose", type: "scene", file: "scene.json", preview: "preview.png" }, ["scene.json"]);
  await project("site", { title: "Site", type: "web", file: "index.html", preview: "preview.png" }, ["index.html"]);
  const engine = createWallpaperEngine({ root });
  const snapshot = await engine.snapshot();
  assert.equal(snapshot.available, true);
  const idOf = (title) => snapshot.items.find((item) => item.title === title)?.id;

  assert.equal((await engine.resolveLive(idOf("Packed"))).file, "scene.pkg");
  assert.equal((await engine.resolveLive(idOf("Loose"))).file, "scene.json");
  assert.equal((await engine.resolveLive(idOf("Site"))).file, "index.html");
});

test("the engine reader refuses symlinks that lead outside a wallpaper project", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "se-engine-links-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "steamapps", "common", "wallpaper_engine");
  const workshop = join(base, "steamapps", "workshop", "content", "431960");
  const outside = join(base, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "config.json"), "{}");
  await writeFile(join(outside, "poster.png"), "outside poster");
  await writeFile(join(outside, "scene.json"), "{}");
  await writeFile(join(outside, "index.html"), "<canvas></canvas>");
  const project = async (folder, fields) => {
    const dir = join(workshop, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "project.json"), JSON.stringify({ title: folder, preview: "preview.png", ...fields }));
    await writeFile(join(dir, "preview.png"), "poster");
    return dir;
  };
  const poster = await project("poster-link", { type: "scene", file: "scene.pkg" });
  const scene = await project("scene-link", { type: "scene", file: "scene.json" });
  const site = await project("site-link", { type: "web", file: "index.html" });
  try {
    await rm(join(poster, "preview.png"));
    await rm(join(scene, "preview.png"));
    await rm(join(site, "preview.png"));
    await symlink(join(outside, "poster.png"), join(poster, "preview.png"));
    await symlink(join(outside, "scene.json"), join(scene, "scene.json"));
    await symlink(join(outside, "index.html"), join(site, "index.html"));
  } catch (failure) {
    if (failure.code === "EPERM" || failure.code === "EACCES" || failure.code === "UNKNOWN") return t.skip("this machine cannot create symlinks for the test");
    throw failure;
  }
  const engine = createWallpaperEngine({ root });
  const snapshot = await engine.snapshot();
  assert.deepEqual(snapshot.items.map((item) => item.title), ["site-link", "scene-link"], "a project whose poster leads outside is not listed");
  const idOf = (title) => snapshot.items.find((item) => item.title === title).id;
  assert.equal(await engine.resolveLive(idOf("scene-link")), null, "a loose scene cannot read its JSON through an outside link");
  assert.equal(await engine.resolveLive(idOf("site-link")), null, "a web project cannot serve its page through an outside link");
});

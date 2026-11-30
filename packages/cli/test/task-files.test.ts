import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addTaskFile, listTaskFiles, readTaskFile, removeTaskFile, TASK_FILE_MAX_BYTES, taskFilesDir } from "../src/task-files.ts";

const state = () => mkdtempSync(join(tmpdir(), "sb-files-"));
const bytes = (s: string) => new TextEncoder().encode(s);

describe("files the person attaches to a task", () => {
  it("keeps each file under an ASCII name of its own, and lists it with the name it was given", () => {
    const dir = state();
    const a = addTaskFile(dir, "t1", "売上 2026Q3.xlsx", bytes("x"), new Date("2026-11-30T00:00:00Z"));
    const b = addTaskFile(dir, "t1", "deck.pptx", bytes("yy"), new Date("2026-11-30T00:01:00Z"));

    expect(a.name).toMatch(/^[0-9a-z]+-2026Q3\.xlsx$/);
    expect(b.name).toMatch(/^[0-9a-z]+-deck\.pptx$/);
    const listed = listTaskFiles(dir, "t1");
    expect(listed.map((f) => [f.title, f.size])).toEqual([["売上 2026Q3.xlsx", 1], ["deck.pptx", 2]]);
    expect(listed[0]!.path).toBe(join(taskFilesDir(dir, "t1"), a.name));
    expect(listTaskFiles(dir, "other")).toEqual([]);
  });

  it("keeps two files of the same name apart", () => {
    const dir = state();
    const a = addTaskFile(dir, "t1", "memo.txt", bytes("1"));
    const b = addTaskFile(dir, "t1", "memo.txt", bytes("2"));

    expect(a.name).not.toBe(b.name);
    expect(readTaskFile(dir, "t1", a.name)!.body.toString()).toBe("1");
    expect(readTaskFile(dir, "t1", b.name)!.body.toString()).toBe("2");
  });

  it("drops folders from the given name and refuses an empty, nameless or too large file", () => {
    const dir = state();
    expect(addTaskFile(dir, "t1", "../../etc/passwd", bytes("x")).title).toBe("passwd");
    expect(readdirSync(taskFilesDir(dir, "t1")).every((n) => !n.includes("/"))).toBe(true);
    expect(() => addTaskFile(dir, "t1", "a.txt", new Uint8Array())).toThrow(/empty/);
    expect(() => addTaskFile(dir, "t1", "..", bytes("x"))).toThrow(/name/);
    expect(() => addTaskFile(dir, "t1", "big.bin", new Uint8Array(TASK_FILE_MAX_BYTES + 1))).toThrow(/50 MB/);
  });

  it("reads only a kept name: not the index, not a path, not a link out of the folder", () => {
    const dir = state();
    addTaskFile(dir, "t1", "a.txt", bytes("a"));
    const secret = join(dir, "secret.txt");
    writeFileSync(secret, "TOPSECRET");
    symlinkSync(secret, join(taskFilesDir(dir, "t1"), "zz-link.txt"));
    writeFileSync(join(taskFilesDir(dir, "t1"), "index.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(taskFilesDir(dir, "t1"), "index.json"), "utf8")), "zz-link.txt": { title: "link", addedAt: "" } }));

    for (const name of ["index.json", "../secret.txt", "zz-link.txt", "nothing-here.txt"]) expect(readTaskFile(dir, "t1", name), name).toBeNull();
  });

  it("removes one file and leaves the others", () => {
    const dir = state();
    const a = addTaskFile(dir, "t1", "a.txt", bytes("a"));
    const b = addTaskFile(dir, "t1", "b.txt", bytes("b"));

    expect(removeTaskFile(dir, "t1", a.name)).toBe(true);
    expect(removeTaskFile(dir, "t1", a.name)).toBe(false);
    expect(removeTaskFile(dir, "t1", "index.json")).toBe(false);
    expect(listTaskFiles(dir, "t1").map((f) => f.name)).toEqual([b.name]);
  });
});

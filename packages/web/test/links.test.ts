import { describe, expect, it } from "vitest";
import { splitLinks } from "../src/view.ts";

const DRIVE = "https://drive.google.com/drive/folders/1H9TUAXfe8LsXd7QA_lCdUnBQjPJbFBH7";

describe("links in written text", () => {
  it("splits a text into plain parts and http(s) links, stopping at Japanese brackets and punctuation", () => {
    expect(splitLinks(`配布資料（Drive: ${DRIVE}）は、別のデータソース。`)).toEqual([
      { text: "配布資料（Drive: " },
      { text: DRIVE, url: DRIVE },
      { text: "）は、別のデータソース。" },
    ]);
    expect(splitLinks("see https://a.example/x?y=1, and (https://b.example/z).")).toEqual([
      { text: "see " },
      { text: "https://a.example/x?y=1", url: "https://a.example/x?y=1" },
      { text: ", and (" },
      { text: "https://b.example/z", url: "https://b.example/z" },
      { text: ")." },
    ]);
  });

  it("leaves text without links, and non-http schemes, as plain text", () => {
    expect(splitLinks("リンクなし")).toEqual([{ text: "リンクなし" }]);
    expect(splitLinks("javascript:alert(1)")).toEqual([{ text: "javascript:alert(1)" }]);
  });
});

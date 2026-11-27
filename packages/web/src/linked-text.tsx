// Written text (a task's description) with its http(s) URLs as links that open in a new tab. Text stays text.
import { Link } from "@astryxdesign/core/Link";
import { safeUrl, splitLinks } from "./view.ts";

export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        p.url ? (
          <Link key={i} href={safeUrl(p.url)} target="_blank" rel="noopener" {...({ "data-testid": "text-link" } as object)}>
            {p.text}
          </Link>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

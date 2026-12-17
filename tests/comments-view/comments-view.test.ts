import { describe, expect, it } from "vitest";
import { COMMENT_MAX, COMMENT_TOO_LONG, commentLength, firstLine, trimComment } from "../../src/lib/comments/view";

describe("comments from job 2 §4.2, §4.3 and §6.3", () => {
  it("takes only the first line, whether the separator is LF, CRLF or CR", () => {
    for (const separator of ["\n", "\r\n", "\r"]) {
      expect(firstLine(`pierwsza${separator}druga`)).toBe("pierwsza");
    }
  });

  // Job 2 AC20's rule (counted after trimming, in code points) at CZĘŚCI AC66's limit of 2000.
  it("allows 2000 Polish code points after surrounding whitespace, but counts 2001", () => {
    const body = "ą".repeat(2000);
    expect(trimComment(`\n ${body} \r\n`)).toBe(body);
    expect(commentLength(`\n ${body} \r\n`)).toBe(2000);
    expect(commentLength(`${body}ą`)).toBe(2001);
  });

  it("CZĘŚCI AC66/AC67: the whole comment's limit is 2000, and the too-long text names it", () => {
    expect(COMMENT_MAX).toBe(2000);
    expect(COMMENT_TOO_LONG).toContain("2000");
  });

  it("CZĘŚCI AC66/AC67: trimmed 2000 is within the limit, 2001 is over it, surrounding whitespace never counts", () => {
    const max = "ż".repeat(2000);
    expect(commentLength(`  \t${max}\n\n `)).toBeLessThanOrEqual(COMMENT_MAX);
    expect(commentLength(`  \t${max}\n\n `)).toBe(2000);
    expect(commentLength(`${max}ż`)).toBeGreaterThan(COMMENT_MAX);
    // A surrogate pair (one code point, two UTF-16 units) counts once, as char_length does in the database.
    expect(commentLength("😀".repeat(2000))).toBe(2000);
    expect(commentLength("😀".repeat(2001))).toBeGreaterThan(COMMENT_MAX);
  });

});

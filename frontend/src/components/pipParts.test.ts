import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Pip from "./Pip";
import { PIP_ART } from "./pipArt";

const css = readFileSync(join(__dirname, "..", "styles", "game-feel.css"), "utf8");
const svgDir = join(__dirname, "..", "..", "public", "pip");

describe("Pip parts", () => {
  it("renders the mood artwork inline, with the animatable groups", () => {
    const html = renderToStaticMarkup(createElement(Pip, { mood: "cheer", action: "best" }));
    expect(html).toContain("<svg");
    expect(html).not.toContain("<img");
    expect(html).toContain('class="pip pip--cheer pip--best"');
    for (const part of ["pip-wings", "pip-wing-l", "pip-wing-r", "pip-eyes", "pip-crest"]) {
      expect(html).toContain(`class="${part}"`);
    }
  });

  it("every mood has the same parts, and the public SVGs match the inline art", () => {
    for (const mood of ["wow", "focus", "cheer", "soft"] as const) {
      const art = PIP_ART[mood];
      for (const part of ["pip-wings", "pip-wing-l", "pip-wing-r", "pip-eyes", "pip-crest"]) {
        expect(art, `${mood} ${part}`).toContain(`class="${part}"`);
      }
    }
    const publicFiles: Record<string, string> = { wow: "pip-wow.svg", focus: "pip-focus.svg", cheer: "pip-happy.svg", soft: "pip-soft.svg" };
    for (const [mood, file] of Object.entries(publicFiles)) {
      const svg = readFileSync(join(svgDir, file), "utf8");
      expect(svg, file).toContain('class="pip-eyes"');
      expect(svg, file).toContain('class="pip-wing-l"');
      expect(svg, file).toContain('class="pip-wing-r"');
      expect(svg, file).toContain('class="pip-crest"');
      const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").trim();
      expect(PIP_ART[mood as keyof typeof PIP_ART].trim(), mood).toBe(inner);
    }
  });

  it("a custom artwork (src) keeps the <img> and has no parts to animate", () => {
    const html = renderToStaticMarkup(createElement(Pip, { mood: "cheer", src: "/pip/pip-christmas.svg" }));
    expect(html).toContain("<img");
    expect(html).not.toContain("pip-eyes");
  });

  it("the eyes blink every 3 to 5 seconds, and the wings flutter at idle", () => {
    const blink = /\.pip-eyes \{[^}]*animation: pip-blink ([\d.]+)s/.exec(css);
    expect(blink).not.toBeNull();
    const seconds = Number(blink![1]);
    expect(seconds).toBeGreaterThanOrEqual(3);
    expect(seconds).toBeLessThanOrEqual(5);
    expect(css).toMatch(/\.pip--idle \.pip-wing-l \{ animation: pip-flutter-l/);
    expect(css).toMatch(/\.pip--best \.pip-wing-l, \.pip--better \.pip-wing-l, \.pip--reward \.pip-wing-l \{ animation: pip-flap-l/);
  });

  it("everything Pip's parts do is off under reduced motion", () => {
    const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media).toMatch(/\.pip-wing-l, \.pip-wing-r, \.pip-eyes \{ animation: none !important; \}/);
  });
});

import { describe, it, expect } from 'vitest';
import { freezeViewportUnitsInCss as f, freezeViewportUnitsInHtml as fh, inlineStylesheetLinks, absolutizeCssUrls, fontFaceUrls, replaceCssUrls } from '../src/capture/cssFreeze';

const W = 1425, H = 900;
describe('freezeViewportUnitsInCss', () => {
  it('freezes values', () => {
    expect(f('.a{height:100vh;width:50vw}', W, H)).toBe('.a{height:900px;width:712.5px}');
    expect(f('.a{min-height:min(68svh,826px)}', W, H)).toBe('.a{min-height:min(612px,826px)}');
    expect(f('.a{--hero:calc(100dvh - 2rem)}', W, H)).toBe('.a{--hero:calc(900px - 2rem)}');
    expect(f('.a{inline-size:10vi;block-size:10vb;x:10vmin;y:10vmax}', W, H)).toBe('.a{inline-size:142.5px;block-size:90px;x:90px;y:142.5px}');
  });
  it('leaves selectors, at-rule preludes, strings and urls alone', () => {
    expect(f('.h-\\[100vh\\] { height: 100vh; }', W, H)).toBe('.h-\\[100vh\\] { height: 900px; }');
    expect(f('@media (min-width: 50vw) { .a { top: 10vh } }', W, H)).toBe('@media (min-width: 50vw) { .a { top: 90px } }');
    expect(f('.a{content:"100vh tall"}', W, H)).toBe('.a{content:"100vh tall"}');
    const font = '@font-face{src:url(data:font/woff2;base64,AAA/9vw/BBB+3vh+CC) format("woff2")}';
    expect(f(font, W, H)).toBe(font);
    expect(f('.a{background:url("img-100vh.png") 0 10vh}', W, H)).toBe('.a{background:url("img-100vh.png") 0 90px}');
  });
  it('handles nesting and identifiers that contain units', () => {
    expect(f('.a{height:100vh;&:hover{height:50vh}}', W, H)).toBe('.a{height:900px;&:hover{height:450px}}');
    expect(f('.a{--header-100vh:1px;grid-area:a100vh}', W, H)).toBe('.a{--header-100vh:1px;grid-area:a100vh}');
  });
  it('handles escapes, comments with apostrophes, and uppercase units', () => {
    expect(f(".before\\:content-\\[\\'\\'\\]::before{content:\"\";height:10vh} .b{height:100vh} .c{width:50vw}", W, H))
      .toBe(".before\\:content-\\[\\'\\'\\]::before{content:\"\";height:90px} .b{height:900px} .c{width:712.5px}");
    expect(f("a{/* don't shrink */ height:100vh;}", W, H)).toBe("a{/* don't shrink */ height:900px;}");
    expect(f('a{height:100VH;width:10cqh}', W, H)).toBe('a{height:900px;width:10cqh}');
  });
  it('leaves page text that looks like a style attribute alone', () => {
    expect(fh('<p>write style="height:50vh" to do it</p><b style="top:10vh">x</b>', W, H)).toBe('<p>write style="height:50vh" to do it</p><b style="top:90px">x</b>');
  });
  it('fixes style tags and attributes in HTML', () => {
    const html = '<style>.h-\\[100vh\\]{height:100vh}</style><div class="h-[100vh]" style="height: 50vh; font-family: &quot;100vh&quot;"></div>';
    expect(fh(html, W, H)).toBe('<style>.h-\\[100vh\\]{height:900px}</style><div class="h-[100vh]" style="height: 450px; font-family: &quot;100vh&quot;"></div>');
  });
});

describe('inlineStylesheetLinks', () => {
  it('inlines fetchable links and keeps the rest', async () => {
    const html = '<head><link rel="stylesheet" href="https://cdn.x/a.css" media="screen"><link rel="stylesheet" href="https://cdn.x/b.css"><link rel="icon" href="https://x/i.png"></head>';
    const r = await inlineStylesheetLinks(html, async u => (u.endsWith('a.css') ? '.a{background:url(bg.png)}</style>' : null));
    expect(r.inlined).toBe(1); expect(r.left).toBe(1);
    expect(r.html).toContain('<style data-md-href="https://cdn.x/a.css" media="screen">.a{background:url("https://cdn.x/bg.png")}<\\/style></style>');
    expect(r.html).toContain('<link rel="stylesheet" href="https://cdn.x/b.css">');
    expect(r.html).toContain('rel="icon"');
  });
  it('skips inactive sheets (data-href, alternate, disabled)', async () => {
    const html = '<link rel="stylesheet" data-href="https://x/t.css"><link rel="alternate stylesheet" href="https://x/a.css"><link rel="stylesheet" href="https://x/d.css" disabled><link rel="stylesheet" href="https://x/ok.css">';
    const seen: string[] = [];
    const r = await inlineStylesheetLinks(html, async u => { seen.push(u); return '.a{}'; });
    expect(seen).toEqual(['https://x/ok.css']); expect(r.inlined).toBe(1);
  });
  it('finds one font file per @font-face, woff2 first', () => {
    const html = '<style>@font-face{font-family:A;src:url("https://f/a.woff") format("woff"),url("https://f/a.woff2") format("woff2")}@font-face{src:url(data:font/woff2;base64,AA)}</style>';
    expect(fontFaceUrls(html)).toEqual(['https://f/a.woff2']);
    expect(replaceCssUrls(html, { 'https://f/a.woff2': 'data:font/woff2;base64,ZZ' })).toContain('url("data:font/woff2;base64,ZZ")');
  });
  it('absolutizes @import', () => {
    expect(absolutizeCssUrls('@import "x.css";', 'https://cdn.x/css/a.css')).toBe('@import "https://cdn.x/css/x.css";');
  });
});

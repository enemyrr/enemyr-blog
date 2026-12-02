export type Underline = {
  left: number;
  right: number;
  // Distance from the baseline to the top of the line
  offset: number;
  thickness: number;
  color: string;
};

export type Letter = {
  char: string;
  font: string;
  color: string;
  // Draw origin
  x: number;
  baseline: number;
  // Ink box used for collisions
  left: number;
  right: number;
  top: number;
  bottom: number;
  underline: Underline | null;
  hp: number;
  maxHp: number;
  hitAge: number;
};

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function graphemes(text: string) {
  if (!segmenter) return Array.from(text).map((segment, i, all) => ({ segment, index: all.slice(0, i).join('').length }));
  return Array.from(segmenter.segment(text), ({ segment, index }) => ({ segment, index }));
}

// Distance from a character's box top to its baseline as the browser lays it out, since canvas font metrics are rounded
function measureAscent(parent: Element, range: Range) {
  const box = document.createElement('span');
  box.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
  const text = document.createTextNode('x');
  const probe = document.createElement('span');
  probe.style.cssText = 'display:inline-block;width:0;height:0';
  box.append(text, probe);
  parent.append(box);
  range.selectNodeContents(text);
  const ascent = probe.getBoundingClientRect().bottom - range.getBoundingClientRect().top;
  box.remove();
  return ascent;
}

// Reads every visible character in `root` as a positioned, drawable letter
export function collectLetters(root: HTMLElement, ctx: CanvasRenderingContext2D, maxBottom: number): Letter[] {
  const letters: Letter[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const width = document.documentElement.clientWidth;
  // Last underlined letter, so the line can bridge spaces inside a link
  let prev = null as { letter: Letter; link: Element; top: number } | null;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const parent = text.parentElement;
    if (!parent || !text.data.trim()) continue;
    const style = getComputedStyle(parent);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const link = parent.closest('a');
    const linkStyle = link ? getComputedStyle(link) : null;
    const underlined = !!linkStyle?.textDecorationLine.includes('underline');
    ctx.font = font;
    const ascent = measureAscent(parent, range);

    for (const { segment, index } of graphemes(text.data)) {
      if (!segment.trim()) continue;
      range.setStart(text, index);
      range.setEnd(text, index + segment.length);
      const rect = range.getClientRects()[0];
      if (!rect || rect.width < 1 || rect.height < 4) continue;
      if (rect.top < 0 || rect.bottom > maxBottom || rect.right > width) continue;

      const m = ctx.measureText(segment);
      const baseline = rect.top + ascent;
      const left = rect.left - m.actualBoundingBoxLeft;
      const right = Math.max(left + 2, rect.left + m.actualBoundingBoxRight);
      const top = baseline - m.actualBoundingBoxAscent;
      const bottom = Math.max(top + 2, baseline + m.actualBoundingBoxDescent);
      const hp = link ? 3 : 1;
      const underline: Underline | null =
        link && linkStyle && underlined
          ? {
              left: rect.left,
              right: rect.right,
              offset: parseFloat(linkStyle.textUnderlineOffset) || 0,
              thickness: parseFloat(linkStyle.textDecorationThickness) || 1,
              color: linkStyle.textDecorationColor
            }
          : null;
      const letter: Letter = { char: segment, font, color: style.color, x: rect.left, baseline, left, right, top, bottom, underline, hp, maxHp: hp, hitAge: 1 };

      if (underline && link && prev?.link === link && Math.abs(prev.top - rect.top) < 1 && prev.letter.underline) {
        prev.letter.underline.right = rect.left;
      }
      prev = underline && link ? { letter, link, top: rect.top } : null;
      letters.push(letter);
    }
  }
  return letters;
}

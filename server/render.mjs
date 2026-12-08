import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
export const LARGE = 1600,
  SMALL = 480;

/** Every page of a PDF as PNG, about LARGE pixels wide, in page order. Needs poppler-utils. */
export async function pdfPages(pdf, pdftoppm = process.env.PDFTOPPM || 'pdftoppm') {
  const dir = await mkdtemp(join(tmpdir(), 'slides-pdf-'));
  try {
    await writeFile(join(dir, 'in.pdf'), pdf);
    await run(pdftoppm, ['-png', '-scale-to-x', String(LARGE), '-scale-to-y', '-1', 'in.pdf', 'p'], {
      cwd: dir,
      timeout: 300000,
      maxBuffer: 1 << 20,
    });
    const files = (await readdir(dir)).filter(f => /^p-\d+\.png$/.test(f));
    files.sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    return Promise.all(files.map(f => readFile(join(dir, f))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The two stored sizes as WebP, plus the picture's size in pixels. */
export async function slideImages(png) {
  const large = await sharp(png)
    .resize({ width: LARGE, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({
      resolveWithObject: true,
    });
  const small = await sharp(png).resize({ width: SMALL }).webp({ quality: 75 }).toBuffer();
  return { large: large.data, small, width: large.info.width, height: large.info.height };
}

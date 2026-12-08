// Text from a slide in the Slides API's JSON: shapes, tables and groups, and the speaker notes.
const textRuns = text =>
  (text?.textElements || []).map(t => t.textRun?.content ?? t.autoText?.content ?? '').join('');

function collect(elements = [], out = []) {
  for (const el of elements) {
    if (el.shape?.text) out.push({ text: textRuns(el.shape.text), type: el.shape.placeholder?.type || '' });
    if (el.table)
      for (const row of el.table.tableRows || [])
        for (const cell of row.tableCells || [])
          if (cell.text) out.push({ text: textRuns(cell.text), type: '' });
    if (el.elementGroup) collect(el.elementGroup.children, out);
  }
  return out;
}

const tidy = s =>
  s
    .replace(/[\u000b\r]/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();

export function slideText(slide) {
  const parts = collect(slide.pageElements);
  const titlePart = parts.find(p => p.type === 'TITLE' || p.type === 'CENTERED_TITLE');
  const body = tidy(
    parts
      .filter(p => p !== titlePart)
      .map(p => p.text)
      .join('\n'),
  );
  let title = tidy(titlePart?.text || '');
  if (!title) title = body.split('\n')[0]?.slice(0, 120) || '';
  const notesPage = slide.slideProperties?.notesPage;
  const notesId = notesPage?.notesProperties?.speakerNotesObjectId;
  const notesShape = notesPage?.pageElements?.find(el => el.objectId === notesId);
  return {
    title: title.replace(/\n/g, ' '),
    body,
    notes: tidy(textRuns(notesShape?.shape?.text)),
    skipped: !!slide.slideProperties?.isSkipped,
  };
}

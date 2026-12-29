// IDs 0–9 retain the original divisions, 3–3–2 and named figures.
export const divisions = [1, .5, .25, .125, .0625, 1 / 3, 1 / 6];
const groups = [
  { id: 10, gaps: [3,2] },
  { id: 11, gaps: [2,2,3] },
  { id: 12, gaps: [3,2,2] },
  { id: 7, gaps: [3,3,2] },
  { id: 13, gaps: [3,2,3] },
  { id: 14, gaps: [2,3,3] },
  { id: 15, gaps: [3,3,2,2] },
  { id: 16, gaps: [3,2,3,2] },
  { id: 17, gaps: [3,3,2,2,2] },
  { id: 18, gaps: [3,3,3,3,4] },
  { id: 19, gaps: [3,3,2,3,2,3] },
];
export const rhythmNames = ['1/4', '1/8', '1/16', '1/32', '1/64', '1/8T', '1/16T'];
rhythmNames[8] = 'Разгон';
rhythmNames[9] = 'Вопрос–ответ';
export const rhythmFamilies = [
  divisions.map((_, id) => id),
  groups.map(group => group.id),
  [8, 9],
];

function cycle(gaps: number[]) {
  let length = 0;
  const hits = gaps.map(gap => {
    const start = length;
    length += gap;
    return start;
  });
  return { length, hits };
}

export const cycles = new Map<number, ReturnType<typeof cycle>>();
for (const { id, gaps } of groups) {
  rhythmNames[id] = gaps.join('–');
  cycles.set(id, cycle(gaps));
}
cycles.set(8, cycle([4, 4, 2, 2, 1, 1, 1, 1]));
cycles.set(9, cycle([2, 1, 5, 3, 2, 2, 1]));

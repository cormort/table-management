import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  findDuplicateNames
} from '../src/js/utils.js';
import {
  makeSeats,
  positions,
  detectSeatOverlaps,
  tableFootprint,
  tableHitsRect,
  dragLimits,
  clampGroupDelta
} from '../src/js/geometry.js';
import {
  seatTable,
  buildTemplateData,
  templateMeta,
  templateCatalog
} from '../src/js/templates.js';
import {
  sanitizeProjectData,
  buildCsvContent,
  buildProjectSvg
} from '../src/js/exporter.js';

test('all 12 built-in templates have 0 seat overlaps and match catalog counts', () => {
  assert.equal(templateCatalog.length, 12);
  for (const item of templateCatalog) {
    const data = buildTemplateData(item.key);
    const actualSeats = data.tables.reduce((sum, t) => sum + t.seats.length, 0);
    assert.equal(actualSeats, item.seats, `${item.key} seat count mismatch`);
    assert.equal(data.tables.length, item.tables, `${item.key} table count mismatch`);
    assert.equal(`${data.roomW}x${data.roomH}`, item.size.replace('×', 'x'));
    const overlaps = detectSeatOverlaps(data.tables);
    assert.equal(overlaps.size, 0, `${item.key} has ${overlaps.size} overlapping seats`);
  }
});

test('exhaustive sweep across all 6 table types (n=1..40, side=0..4) produces 0 seat overlaps', () => {
  const types = ['rect', 'classroom', 'round', 'oval', 'uShape', 'hollowSquare'];
  for (const type of types) {
    for (let n = 1; n <= 40; n++) {
      for (let side = 0; side <= 4; side++) {
        const t = seatTable('test', type, 0, 0, n, side);
        const overlaps = detectSeatOverlaps([t]);
        assert.equal(overlaps.size, 0, `${type} n=${n} side=${side} had ${overlaps.size} overlaps`);
      }
    }
  }
});

test('makeSeats assigns exactly 1 chairman at expected edge per table type', () => {
  // rect with left side seat
  const rectLeft = makeSeats(13, 1, 'left', 'rect');
  assert.equal(rectLeft.filter(s => s.role === 'chairman').length, 1);
  assert.equal(rectLeft[13].role, 'chairman');

  // rect bottom center
  const rectBottom = makeSeats(8, 0, 'bottom', 'rect');
  assert.equal(rectBottom.filter(s => s.role === 'chairman').length, 1);
  assert.equal(rectBottom[6].role, 'chairman');

  // hollowSquare top / right / bottom / left
  for (const pos of ['top', 'right', 'bottom', 'left']) {
    const hs = makeSeats(17, 0, pos, 'hollowSquare');
    assert.equal(hs.filter(s => s.role === 'chairman').length, 1, `hollowSquare ${pos}`);
  }

  // round positions
  const roundBottom = makeSeats(8, 0, 'bottom', 'round');
  assert.equal(roundBottom[4].role, 'chairman');
});

test('sanitizeProjectData gracefully normalizes malformed inputs', () => {
  const sanitized = sanitizeProjectData({
    roomW: 100, // clamped up to 600
    roomH: 99999, // clamped down to 3000
    stage: null,
    structures: [null, { type: 'wall-h', x: 'abc', y: 10 }],
    tables: [{ type: 'unknownType', seats: [null, { role: 'hacker', name: 'Alice' }] }]
  });
  assert.equal(sanitized.roomW, 600);
  assert.equal(sanitized.roomH, 3000);
  assert.equal(sanitized.structures.length, 1);
  assert.equal(sanitized.tables.length, 1);
  assert.equal(sanitized.tables[0].type, 'rect');
  assert.equal(sanitized.tables[0].seats[0].role, 'normal');
  assert.equal(sanitized.tables[0].seats[0].name, 'Alice');
});

test('buildCsvContent emits UTF-8 BOM and neutralizes formula injection', () => {
  const csv = buildCsvContent({
    meetingName: '=CMD()',
    tables: [{
      name: '+Table1',
      type: 'rect',
      x: 10,
      y: 20,
      seats: [{ no: '1', name: '@attacker', role: 'normal' }]
    }]
  });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"\'=CMD()"'));
  assert.ok(csv.includes('"\'+Table1"'));
  assert.ok(csv.includes('"\'@attacker"'));
});

test('buildProjectSvg renders header title, uShape path, hollowSquare frame, and rotated seats', () => {
  const execData = buildTemplateData('executive');
  const commData = buildTemplateData('committee');
  const combined = {
    ...execData,
    tables: [...execData.tables, ...commData.tables]
  };
  const svg = buildProjectSvg(combined);
  assert.ok(svg.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('首長會議座位配置表'));
  assert.ok(svg.includes('<path d="M ')); // uShape path
  assert.ok(svg.includes('fill="none" stroke="#8b5e34"')); // hollowSquare/uShape stroke
  assert.ok(svg.includes('rotate('));
});

test('findDuplicateNames identifies duplicate attendee names across tables', () => {
  const dup = findDuplicateNames([
    { seats: [{ id: 's1', name: '王小明' }, { id: 's2', name: '' }, { id: 's3', name: '李大華' }] },
    { seats: [{ id: 's4', name: '王小明' }, { id: 's5', name: '陳建宏' }] }
  ]);
  assert.deepEqual(dup.names, ['王小明']);
  assert.equal(dup.seatIds.has('s1'), true);
  assert.equal(dup.seatIds.has('s4'), true);
  assert.equal(dup.seatIds.has('s3'), false);
});

test('rotated tables preserve rotation in sanitizeProjectData, SVG export, and SAT overlap check', () => {
  const t = seatTable('旋轉桌', 'rect', 200, 200, 8, 0, 'top', { rotation: 90 });
  assert.equal(detectSeatOverlaps([t]).size, 0);

  const sanitized = sanitizeProjectData({ tables: [{ ...t, rotation: 450 }] });
  assert.equal(sanitized.tables[0].rotation, 90);

  const svg = buildProjectSvg(sanitized);
  assert.ok(svg.includes(`rotate(90, ${t.x + t.w / 2}, ${t.y + t.h / 2})`));
});

test('built HTML contains every source line verbatim (build is fresh and not mangled)', () => {
  const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  const html = read('../會議室座位配置管理工具_版型座位防重疊版.html');
  const js = ['utils', 'geometry', 'templates', 'exporter', 'app']
    .map(f => read(`../src/js/${f}.js`).replace(/^import\s[\s\S]*?from\s+'[^']+';$/gm, ''))
    .join('\n');
  for (const line of (js + '\n' + read('../src/styles/main.css')).split('\n')) {
    assert.ok(html.includes(line.replace(/^export /, '')), `missing in built HTML: ${line}`);
  }
});

test('tableFootprint offsets let rotated tables be laid side by side without overlap', () => {
  const a = seatTable('A', 'rect', 0, 0, 16, 0, 'none', { rotation: 90 });
  const b = seatTable('B', 'rect', 0, 0, 8);
  let x = 50;
  for (const t of [a, b]) {
    const fp = tableFootprint(t);
    t.x = Math.round(x + fp.padL);
    t.y = Math.round(120 + fp.padT);
    x += fp.totalW + 40;
  }
  assert.equal(detectSeatOverlaps([a, b]).size, 0);
});

test('SVG export drops control characters that are illegal in XML', () => {
  const t = seatTable('桌', 'rect', 0, 0, 1);
  t.seats[0].name = '王小明\u000b處長';
  const svg = buildProjectSvg(sanitizeProjectData({ tables: [t] }));
  assert.ok(svg.includes('王小明處長'));
  assert.doesNotMatch(svg, /[\x00-\x08\x0B\x0C\x0E-\x1F]/);
});

test('dragLimits keeps rotated tables inside the room and lets oversized tables move', () => {
  assert.deepEqual(dragLimits({ w: 220, h: 60 }, 1200, 800), { minX: 0, maxX: 980, minY: 0, maxY: 740 });
  // 702x160 轉 90 度後外框為 160x702，四邊都要能貼齊場地
  assert.deepEqual(dragLimits({ w: 702, h: 160, rotation: 90 }, 1200, 800), { minX: -271, maxX: 769, minY: 271, maxY: 369 });
  const wide = dragLimits({ w: 1326, h: 60 }, 1200, 800);
  assert.deepEqual([wide.minX, wide.maxX], [-926, 800]);
});

test('clampGroupDelta stops the whole group at the wall without collapsing it', () => {
  const items = [
    { obj: { w: 220, h: 60 }, ox: 100, oy: 200 },
    { obj: { w: 390, h: 60 }, ox: 400, oy: 200 }
  ];
  assert.deepEqual(clampGroupDelta(items, -400, 10, 1200, 800), [-100, 10]);
  assert.deepEqual(clampGroupDelta(items, 900, 0, 1200, 800), [410, 0]);
});

test('tableHitsRect follows arc seats and rotated tables, not the raw x/y/w/h box', () => {
  const rows = buildTemplateData('auditorium').tables;
  const last = rows[4];
  const midY = last.y + last.radius;
  const hits = rows.filter(t => tableHitsRect(t, 700, midY - 10, 800, midY + 10));
  assert.deepEqual(hits.map(t => t.name), [last.name]);
  assert.equal(rows.filter(t => tableHitsRect(t, 700, 106, 800, 128)).length, 0);

  const rot = seatTable('R', 'rect', 100, 300, 16, 0, 'none', { rotation: 90 });
  assert.equal(tableHitsRect(rot, 110, 370, 140, 390), false); // 未旋轉外框的左端，實際為空白
  assert.equal(tableHitsRect(rot, 440, 80, 460, 100), true); // 旋轉後的上端
});

test('chairman on a side seat stays at the short edge, also after save and load', () => {
  for (const key of ['boardroom', 'video']) {
    const raw = buildTemplateData(key);
    for (const t of [raw.tables[0], sanitizeProjectData(JSON.parse(JSON.stringify(raw))).tables[0]]) {
      const chair = t.seats.find(s => s.role === 'chairman');
      const q = positions(t)[chair.id];
      assert.ok(q.x + 70 < t.w * 0.1 && q.y > 0 && q.y < t.h, `${key} chairman at ${q.x},${q.y}`);
    }
  }
});

test('table bodies never overlap in any template; exam desks keep a gap', () => {
  for (const { key } of templateMeta.filter(m => m.key !== 'auditorium')) {
    const ts = buildTemplateData(key).tables;
    const gap = key === 'exam' ? 60 : 0;
    ts.forEach((a, i) => ts.slice(i + 1).forEach(b => {
      const apart = a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;
      assert.ok(apart, `${key}: ${a.name} / ${b.name}`);
    }));
  }
});

test('negotiation template seats the two parties on opposite outer sides', () => {
  const [a, b] = buildTemplateData('negotiation').tables;
  assert.equal(a.rotation, 180);
  assert.equal(b.rotation || 0, 0);
  assert.ok(a.y + a.h < b.y);
});

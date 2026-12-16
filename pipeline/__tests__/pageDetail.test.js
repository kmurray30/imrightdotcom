import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageDetail } from '../index.js';

// What the "building your case" screen stamps for the Wikipedia stages ("23 pages", "kept 9").

test('counts the pages a MediaWiki search fetched', () => {
  const detail = pageDetail({ page_count: 2, pages: [{ title: 'Homing pigeon' }, { title: 'Project Pigeon' }] });
  assert.deepEqual(detail, { count: 2, items: ['Homing pigeon', 'Project Pigeon'] });
});

test('span search has no pages: counts the distinct articles its spans come from', () => {
  const detail = pageDetail({
    page_count: 0,
    pages: [],
    span_matches: {
      'pigeon drones': [{ title: 'Homing pigeon' }, { title: 'Project Pigeon' }],
      'bird surveillance': [{ title: 'Project Pigeon' }, { title: 'Mass surveillance' }],
    },
  });
  assert.deepEqual(detail, { count: 3, items: ['Homing pigeon', 'Project Pigeon', 'Mass surveillance'] });
});

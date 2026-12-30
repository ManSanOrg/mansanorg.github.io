// Starts the invisible Edge for the tests.
// Edge puts every tab into Windows' Alt+Tab list, even from an invisible browser, and Windows keeps it there after Edge has closed.
// msWindowTabManagerPublic is the part of Edge that does this. Playwright's own list has to stay in the switch, because the last --disable-features wins.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

// shortcut: reads the list out of Playwright's bundled code, use an official option if Playwright ever gets one
const code = readFileSync(createRequire(import.meta.url).resolve('playwright-core/package.json').replace('package.json', 'lib/coreBundle.js'), 'utf8');
const own = [...(/disabledFeatures = \[(.*?)\]/s.exec(code)?.[1] ?? '').matchAll(/"(\w+)"/g)].map(m => m[1]);
if (!own.includes('PaintHolding')) throw new Error("Playwright's list of switched-off features was not found; see test/browser.mjs");

export const launch = () => chromium.launch({ channel: 'msedge', args: [`--disable-features=${[...own, 'msWindowTabManagerPublic']}`] });

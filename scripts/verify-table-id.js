const fs = require('fs');

// 旧 1.0.3 / 1.1.2 构建产物中的 getTableId。纯文本表格的 id 必须保持不变，
// 否则已经保存的列宽会失效。
function oldGetTableId(table, sourcePath) {
	const content = table.textContent != null ? table.textContent : '';
	let hash = 5381;
	for (let i = 0; i < content.length; i++) {
		hash = (hash << 5) + hash + content.charCodeAt(i) >>> 0;
	}
	return `${sourcePath}::${hash.toString(36)}`;
}

function extractFunction(src, name) {
	const signature = `function ${name}(`;
	const start = src.indexOf(signature);
	if (start < 0) return null;
	const open = src.indexOf('{', start);
	let depth = 0;
	for (let i = open; i < src.length; i++) {
		const ch = src[i];
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return src.slice(start, i + 1);
		}
	}
	return null;
}

const newSrc = fs.readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
const selectorAt = newSrc.indexOf('var TABLE_CHROME_SELECTOR');
const selectorEnd = selectorAt === -1 ? -1 : newSrc.indexOf(';', selectorAt);
const tableContentForId = extractFunction(newSrc, 'tableContentForId');
const buildTableIdSrc = extractFunction(newSrc, 'buildTableId');
if (selectorAt === -1 || !tableContentForId || !buildTableIdSrc) {
	console.log('FAIL: 未能在新 main.js 中定位 buildTableId');
	process.exit(1);
}
if (!/getTableId\(table, sourcePath\) \{\s*return buildTableId\(/.test(newSrc)) {
	console.log('FAIL: getTableId 没有转到 buildTableId');
	process.exit(1);
}

const buildTableId = new Function(
	`${newSrc.slice(selectorAt, selectorEnd + 1)}\n${tableContentForId}\n${buildTableIdSrc}\nreturn buildTableId;`
)();

const samples = [
	{ textContent: 'Name|Age\nAlice|30', sourcePath: 'notes/test.md' },
	{ textContent: '中文表格 内容 测试', sourcePath: 'daily/2026-10-05.md' },
	{ textContent: '', sourcePath: 'untitled.md' },
	{ textContent: 'x'.repeat(1000) + '😀 emoji', sourcePath: 'a b/c d.md' },
	{ textContent: 'same content', sourcePath: 'file with ::in name.md' }
];

let ok = true;
for (const s of samples) {
	const a = oldGetTableId(s, s.sourcePath);
	const b = buildTableId(s, s.sourcePath);
	const mark = a === b ? 'PASS' : 'FAIL';
	if (a !== b) ok = false;
	console.log(mark, JSON.stringify(a), a === b ? '==' : '!=', JSON.stringify(b));
}
console.log(ok ? `\nPASS: 新旧 getTableId 对 ${samples.length} 个样本（含中文/emoji/空内容/特殊路径）输出完全一致，已存列宽不受影响` : '\nFAIL');
process.exit(ok ? 0 : 1);

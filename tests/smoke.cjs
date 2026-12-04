const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const source = fs.readFileSync("app.js", "utf8");
const header = source.slice(0, source.indexOf("let db,"));
const context = { document: {}, console };
vm.createContext(context);
vm.runInContext(
  header +
    `
if (cents('12.34') !== 1234 || cents('0') !== 0 || money(1234) !== '12.34') throw Error('金额转换失败');
if (esc('<img onerror="x">') !== '&lt;img onerror=&quot;x&quot;&gt;') throw Error('转义失败');
let rejected = false; try { cents('1.234') } catch { rejected = true } if (!rejected) throw Error('无效金额被接受');
`,
  context,
);
assert.ok(true);
console.log("基础金额与 HTML 转义检查通过");

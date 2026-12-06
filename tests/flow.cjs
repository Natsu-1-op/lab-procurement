const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const code = fs.readFileSync("app.js", "utf8");
let data = {
  users: {
    admin: {
      name: "管理员",
      roles: { admin: true },
      password: "secret",
      version: 1,
      active: true,
    },
    approver: {
      name: "老师",
      roles: { approver: true },
      password: "secret",
      version: 1,
      active: true,
    },
    member: {
      name: "成员",
      roles: {},
      password: "secret",
      version: 1,
      active: true,
    },
  },
  orders: {},
  logs: {},
};
let listeners = [];
let connectionCallback,
  suspendTransactions = false,
  suspendedUpdate,
  releaseSuspended;
const clone = (x) => structuredClone(x);
const get = (path) =>
  path
    .split("/")
    .filter(Boolean)
    .reduce((v, k) => v?.[k], data);
const snap = (v) => ({ val: () => clone(v) });
const db = {
  ref(path = "") {
    return {
      on(event, cb) {
        if (path === ".info/connected") {
          connectionCallback = cb;
          queueMicrotask(() => cb(snap(true)));
          return;
        }
        listeners.push(cb);
        queueMicrotask(() => cb(snap(data)));
      },
      async transaction(update) {
        if (suspendTransactions) {
          suspendedUpdate = update;
          return await new Promise((resolve) => {
            releaseSuspended = resolve;
          });
        }
        let old = clone(path ? get(path) : data),
          next = update(old);
        if (next === undefined)
          return { committed: false, snapshot: snap(path ? get(path) : data) };
        if (path) {
          let parts = path.split("/");
          let obj = data;
          while (parts.length > 1) obj = obj[parts.shift()];
          obj[parts[0]] = next;
        } else data = next;
        for (const cb of listeners) cb(snap(data));
        return { committed: true, snapshot: snap(next) };
      },
      async once() {
        return snap(path ? get(path) : data);
      },
    };
  },
};
const dom = new JSDOM(
  '<header><div id="who"></div><nav id="nav"></nav></header><div id="network-warning" hidden></div><div id="update-banner" hidden><button id="update-refresh">刷新</button></div><main id="app"></main><div id="toast"></div><dialog id="modal"></dialog>',
  { url: "http://localhost/", runScripts: "outside-only" },
);
const w = dom.window;
w.firebase = {
  initializeApp() {},
  database() {
    return db;
  },
};
w.FIREBASE_CONFIG = { projectId: "test" };
w.confirm = () => {
  throw new Error("unexpected native confirm");
};
w.prompt = () => {
  throw new Error("unexpected native prompt");
};
w.HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
w.HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};

w.eval(code);
const tick = () => new Promise((r) => setTimeout(r, 15));
function set(sel, v) {
  let x = w.document.querySelector(sel);
  assert.ok(x, sel);
  x.value = v;
  x.dispatchEvent(new w.Event("input", { bubbles: true }));
}
function click(sel) {
  let x = w.document.querySelector(sel);
  assert.ok(x, sel);
  x.click();
}
function submit(sel) {
  let x = w.document.querySelector(sel);
  assert.ok(x, sel);
  x.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
}
function nav(p) {
  if (w.document.querySelector(`[data-page="${p}"]`))
    click(`[data-page="${p}"]`);
  else {
    click('[data-page="more"]');
    click(`[data-workspace="${p}"]`);
  }
}
async function modal(values = {}) {
  assert.ok(w.document.querySelector("#modal[open]"), "modal is open");
  for (const [name, value] of Object.entries(values))
    set(`#modal [name="${name}"]`, value);
  submit("#modal-form");
  await tick();
}
async function loginAs(name, password = "secret") {
  set("[name=name]", name);
  set("[name=password]", password);
  submit("#login");
  await tick();
}

(async () => {
  await tick();
  // 1. 登录并验证多条目带价格申请与实时合计、草稿持久化、hash路由
  assert.equal(w.document.querySelector("#login-confirm").hidden, true);
  assert.equal([...w.document.querySelectorAll("#names option")].some(option => option.value === "管理员"), false);
  assert.ok([...w.document.querySelectorAll("#names option")].some(option => option.value === "老师"));
  await loginAs("成员");
  assert.equal(w.document.querySelector('[data-page="buy"]'), null);
  set(".draft [name=name]", "无水乙醇");
  set(".draft [name=spec]", "500mL");
  set(".draft [name=quantity]", "2瓶");
  set(".draft [name=price]", "120.5");
  set(".draft [name=vendor]", "阿拉丁平台");
  assert.match(w.localStorage.getItem("lab-draft:member"), /无水乙醇/);
  assert.match(
    w.document.querySelector(".sticky-submit-info").textContent,
    /120\.50/,
  );
  nav("mine");
  assert.equal(w.location.hash, "#/mine");
  w.location.hash = "#/new";
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  assert.equal(w.document.querySelector(".draft [name=name]").value, "无水乙醇");
  click("#add");
  set(".draft:nth-of-type(2) [name=name]", "丙酮");
  set(".draft:nth-of-type(2) [name=spec]", "500mL");
  set(".draft:nth-of-type(2) [name=quantity]", "1瓶");
  set(".draft:nth-of-type(2) [name=price]", "80");
  set(".draft:nth-of-type(2) [name=vendor]", "国药平台");
  assert.match(
    w.document.querySelector(".sticky-submit-info").textContent,
    /200\.50/,
  );
  submit("#new");
  await tick();
  let o = Object.values(data.orders)[0];
  assert.match(o.id, /^REQ-\d{8}-[A-Z0-9]{4}$/);
  assert.equal(w.localStorage.getItem("lab-draft:member"), null);
  const itemIds = Object.keys(o.items);
  assert.equal(o.items[itemIds[0]].price, 12050);
  assert.equal(o.items[itemIds[1]].price, 8000);

  // 2. 审批人（老师）审批：无采购人指派、选择暂存、并发冲突自动刷新、确认弹窗金额、一键全过与逐条决策
  click("#logout");
  await tick();
  assert.equal(Object.keys(data.users.member.sessions || {}).length, 0);
  await loginAs("老师");
  assert.equal(
    w.document.querySelector('[data-page="approve"] .nav-badge').textContent,
    "2",
  );
  nav("approve");
  const reviewForm = () => w.document.querySelector(".review");
  const submitBtn = () => w.document.querySelector(".submit-review");
  const pickBtn = (iid, pick) =>
    reviewForm().querySelector(`[data-item="${iid}"] [data-pick="${pick}"]`);
  assert.equal(w.document.querySelector('[name="buyer"]'), null);
  assert.equal(submitBtn().disabled, true);

  // 只点「通过」、不碰任何输入框就切页，选择也必须保留（不能依赖 input/change 事件）
  pickBtn(itemIds[0], "approved").click();
  nav("history");
  nav("approve");
  assert.equal(
    pickBtn(itemIds[0], "approved").getAttribute("aria-pressed"),
    "true",
  );
  assert.match(
    w.document.querySelector(".review-counts").textContent,
    /通过 1 项 · 驳回 0 项/,
  );
  assert.equal(submitBtn().disabled, true);

  pickBtn(itemIds[1], "approved").click();
  nav("history");
  nav("approve");
  assert.equal(submitBtn().disabled, false);
  assert.match(submitBtn().textContent, /确认审批 \(2\)/);
  assert.equal(
    pickBtn(itemIds[1], "approved").getAttribute("aria-pressed"),
    "true",
  );

  // 并发冲突：确认弹窗打开期间他人改动 revision，提交后自动刷新到最新版本
  pickBtn(itemIds[1], "rejected").click();
  set(`[data-item="${itemIds[1]}"] [name=reason]`, "组里还有库存");
  Object.values(data.orders)[0].revision++;
  for (const cb of listeners) cb(snap(data));
  submit(".review");
  await modal();
  assert.match(
    w.document.querySelector("#toast").textContent,
    /审批内容已更新/,
  );
  assert.equal(submitBtn().disabled, true);
  assert.equal(w.document.querySelector(".review-counts").textContent, "");
  // 一键全过仍可用，且计数与按钮同步
  click(".approve-all");
  assert.equal(submitBtn().disabled, false);
  assert.match(
    w.document.querySelector(".review-counts").textContent,
    /通过 2 项 · 驳回 0 项/,
  );

  // 重新决策后确认弹窗要能看到每条金额与通过项合计
  set(`[data-item="${itemIds[0]}"] [name=decision]`, "approved");
  set(`[data-item="${itemIds[1]}"] [name=decision]`, "rejected");
  set(`[data-item="${itemIds[1]}"] [name=reason]`, "组里还有库存");
  submit(".review");
  await tick();
  assert.ok(w.document.querySelector("#modal[open] .review-summary"));
  const summaryText = w.document.querySelector("#modal .review-summary").textContent;
  assert.match(summaryText, /无水乙醇/);
  assert.match(summaryText, /¥120\.50/);
  assert.match(summaryText, /丙酮/);
  assert.match(summaryText, /¥80\.00/);
  assert.match(summaryText, /组里还有库存/);
  assert.match(
    w.document.querySelector("#modal .review-total").textContent,
    /通过 1 项 · 合计 ¥120\.50 · 驳回 1 项/,
  );
  await modal();
  o = Object.values(data.orders)[0];
  assert.equal(o.items[itemIds[0]].status, "approved");
  assert.equal(o.items[itemIds[0]].reviewedBy, "老师");
  assert.equal(o.items[itemIds[1]].status, "rejected");

  // 3. 成员本人登录后：已通过条目只可复制再来一单，调价与取消入口收归审批人
  click("#logout");
  await tick();
  await loginAs("成员");
  nav("mine");
  click('[data-mine-tab="handled"]');
  assert.equal(
    w.document.querySelector(`[data-act="adjustprice"][data-o="${o.id}"]`),
    null,
  );
  assert.equal(
    w.document.querySelector(`[data-act="cancel"][data-o="${o.id}"]`),
    null,
  );
  // 伪造按钮绕过界面：事务内的 approver 授权仍应拦截
  const forged = w.document.createElement("button");
  forged.dataset.act = "adjustprice";
  forged.dataset.o = o.id;
  forged.dataset.i = itemIds[0];
  w.document.querySelector("#app").appendChild(forged);
  forged.click();
  await modal({ price: "135.20", reason: "伪造调价" });
  await tick();
  assert.match(w.document.querySelector("#toast").textContent, /权限/);
  assert.equal(data.orders[o.id].items[itemIds[0]].price, 12050);
  forged.remove();
  click(`[data-act="copy"][data-o="${o.id}"][data-i="${itemIds[0]}"]`);
  assert.equal(w.location.hash, "#/new");
  assert.equal(w.document.querySelector('.draft [name="price"]').value, "120.50");

  // 4. 审批人在统计页核账（含按平台汇总、CSV 两位小数）并在全部申请按状态/关键词筛选、调价与取消
  click("#logout");
  await tick();
  await loginAs("老师");
  nav("stats");
  assert.match(w.document.querySelector("#app").textContent, /120\.50/);
  assert.match(w.document.querySelector("#app").textContent, /阿拉丁平台/);
  let csvText = "";
  const origBlob = w.Blob;
  w.Blob = function (parts) {
    csvText = parts.join("");
    return { parts };
  };
  w.URL.createObjectURL = () => "blob:mock";
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = () => {};
  click("#csv");
  assert.match(csvText, /"120\.50","120\.50"/);
  w.Blob = origBlob;

  nav("history");
  set("#history-status", "rejected");
  assert.match(w.document.querySelector("#history-list").textContent, /丙酮/);
  assert.doesNotMatch(
    w.document.querySelector("#history-list").textContent,
    /无水乙醇/,
  );
  // 关键词只在条目字段命中时收窄到该条目，不再把同单其他条目一起带出
  set("#history-status", "");
  set("#history-query", "阿拉丁");
  assert.match(w.document.querySelector("#history-list").textContent, /无水乙醇/);
  assert.doesNotMatch(
    w.document.querySelector("#history-list").textContent,
    /丙酮/,
  );
  // 单号命中则展示整单
  set("#history-query", o.id);
  assert.match(w.document.querySelector("#history-list").textContent, /丙酮/);
  set("#history-query", "");

  set("#history-status", "approved");
  click(`[data-act="adjustprice"][data-o="${o.id}"][data-i="${itemIds[0]}"]`);
  await modal({ price: "130.00", reason: "月结折扣" });
  o = Object.values(data.orders)[0];
  assert.equal(o.items[itemIds[0]].price, 13000);
  assert.equal(o.items[itemIds[0]].originalPrice, 12050);
  assert.equal(o.items[itemIds[0]].priceNote, "月结折扣");
  click(`[data-act="cancel"][data-o="${o.id}"][data-i="${itemIds[0]}"]`);
  await modal({ reason: "供应商缺货取消" });
  assert.equal(data.orders[o.id].items[itemIds[0]].status, "cancelled");
  nav("stats");
  assert.match(w.document.querySelector("#app").textContent, /¥0\.00/);

  // 5. 会话安全：最多 2 端在线（先进先被挤下去）+ 不在页面 1 小时自动失效
  const sess1 = JSON.parse(w.localStorage.getItem("lab-session"));
  assert.ok(sess1.token);
  // 模拟第 2 端和第 3 端陆续登录同一账号，第 1 端应被挤掉
  const now = Date.now();
  data.users.approver.sessions.dev2 = { createdAt: now + 10, lastSeen: now + 10 };
  data.users.approver.sessions.dev3 = { createdAt: now + 20, lastSeen: now + 20 };
  delete data.users.approver.sessions[sess1.token];
  for (const cb of listeners) cb(snap(data));
  await tick();
  assert.ok(w.document.querySelector("#login"), "被挤下线后应回到登录页");
  assert.match(
    w.document.querySelector("#toast").textContent,
    /已在其他设备登录/,
  );

  // 连续 3 次真实登录同一账号，验证 FIFO 只留最新 2 个 token
  data.users.approver.sessions = {};
  await loginAs("老师");
  const tokA = JSON.parse(w.localStorage.getItem("lab-session")).token;
  click("#logout");
  await tick();
  // 保留远端 tokA 模拟第 1 台设备仍在线，接着登录第 2 台设备
  data.users.approver.sessions[tokA] = {
    createdAt: now - 5000,
    lastSeen: now - 5000,
  };
  await loginAs("老师");
  const tokB = JSON.parse(w.localStorage.getItem("lab-session")).token;
  click("#logout");
  await tick();
  // 保留远端 tokA 与 tokB 模拟前两台仍在线，接着登录第 3 台设备
  data.users.approver.sessions[tokA] = {
    createdAt: now - 5000,
    lastSeen: now - 5000,
  };
  data.users.approver.sessions[tokB] = {
    createdAt: now - 2000,
    lastSeen: now - 2000,
  };
  await loginAs("老师");
  const tokC = JSON.parse(w.localStorage.getItem("lab-session")).token;
  const activeTokens = Object.keys(data.users.approver.sessions);
  assert.equal(activeTokens.length, 2);
  assert.equal(activeTokens.includes(tokA), false);
  assert.equal(activeTokens.includes(tokB), true);
  assert.equal(activeTokens.includes(tokC), true);

  // 模拟离开页面超过 1 小时（快进 61 分钟），切回前台自动超时退出
  const origDateNow = w.Date.now;
  const frozenNow = origDateNow();
  w.Date.now = () => frozenNow + 61 * 60 * 1000;
  w.dispatchEvent(new w.Event("focus"));
  await tick();
  w.Date.now = origDateNow;
  assert.ok(w.document.querySelector("#login"), "离开超过 1 小时应退回登录页");
  assert.match(
    w.document.querySelector("#toast").textContent,
    /离开页面超过 1 小时/,
  );
  assert.equal(data.users.approver.sessions[tokC], undefined);

  // 管理员参与的业务日志只对管理员显示。
  data.logs.hiddenActor = {kind:"business",action:"提交申请",actor:"管理员",at:Date.now(),detail:"仅管理员操作的记录"};
  data.logs.hiddenDetail = {kind:"business",action:"备注",actor:"成员",at:Date.now(),detail:"管理员参与的记录"};
  data.logs.visibleBusiness = {kind:"business",action:"备注",actor:"成员",at:Date.now(),detail:"普通业务记录"};
  await loginAs("老师");
  nav("logs");
  assert.doesNotMatch(w.document.querySelector("#log-list").textContent, /管理员/);
  assert.match(w.document.querySelector("#log-list").textContent, /普通业务记录/);
  click("#logout");
  await tick();

  // 6. 管理员：人员管理、日志清除、断网超时、备份与一键重置
  assert.equal([...w.document.querySelectorAll("#names option")].some(option => option.value === "管理员"), false);
  await loginAs("管理员");
  nav("logs");
  assert.match(w.document.querySelector("#log-list").textContent, /仅管理员操作的记录/);
  assert.match(w.document.querySelector("#log-list").textContent, /管理员参与的记录/);
  nav("people");
  click('[data-person="roles"][data-id="member"]');
  assert.equal(w.document.querySelector('#modal [name="drugBuyer"]'), null);
  assert.ok(w.document.querySelector('#modal [name="approver"]'));
  click("#modal-cancel");
  await tick();
  assert.equal(w.document.querySelector('[data-person][data-id="admin"]'), null);
  assert.doesNotMatch(w.document.querySelector("#app").textContent, /管理员/);
  nav("logs");
  click("#clear-logs");
  await modal();
  assert.equal(Object.keys(data.logs).length, 1);

  nav("backup");
  click("#resetbtn");
  await modal({ confirm: "重置" });
  assert.equal(Object.keys(data.orders).length, 0);
  assert.equal(Object.keys(data.logs).length, 0);

  connectionCallback(snap(false));
  assert.equal(w.document.querySelector("#network-warning").hidden, false);
  connectionCallback(snap(true));
  assert.equal(w.document.querySelector("#network-warning").hidden, true);

  console.log(
    "极简申购、审批选择暂存与金额汇总、成员权限、价格调整、对账统计、双端在线与一小时超时检查全部通过",
  );
  w.close();
})().catch((e) => {
  console.error(e);
  w.close();
  process.exitCode = 1;
});

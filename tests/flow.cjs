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
    buyer: {
      name: "采购",
      roles: { drugBuyer: true },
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
    };
  },
};
const dom = new JSDOM(
  '<header><div id="who"></div><nav id="nav"></nav></header><div id="network-warning" hidden></div><main id="app"></main><div id="toast"></div><dialog id="modal"></dialog>',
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
  w.setTimeout(() => this.dispatchEvent(new w.Event("close")), 0);
};

w.eval(code);
const tick = () => new Promise((r) => setTimeout(r, 10));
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
(async () => {
  await tick();
  assert.equal(w.document.querySelector("#login-confirm").hidden, true);
  set("[name=name]", "成员");
  assert.equal(w.document.querySelector("#login-confirm").hidden, true);
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  set(".draft [name=name]", "试剂");
  set(".draft [name=spec]", "500g");
  set(".draft [name=quantity]", "2瓶");
  set(".draft [name=vendor]", "待定");
  assert.match(w.localStorage.getItem("lab-draft:member"), /试剂/);
  click('[data-type="test"]');
  assert.match(
    w.document.querySelector("#modal-title").textContent,
    /切换申请类型/,
  );
  click("#modal-cancel");
  await tick();
  assert.equal(
    w.document.querySelector('[data-type="drug"]').getAttribute("aria-pressed"),
    "true",
  );
  click('[data-type="test"]');
  await modal();
  assert.equal(w.document.querySelector(".draft [name=name]").value, "试剂");
  click('[data-type="drug"]');
  await modal();
  nav("mine");
  assert.equal(w.location.hash, "#/mine");
  w.location.hash = "#new";
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  assert.equal(w.document.querySelector(".draft [name=name]").value, "试剂");
  click("#add");
  set(".draft:nth-of-type(2) [name=name]", "试剂二");
  set(".draft:nth-of-type(2) [name=spec]", "100g");
  set(".draft:nth-of-type(2) [name=quantity]", "1瓶");
  set(".draft:nth-of-type(2) [name=vendor]", "待定");
  submit("#new");
  await tick();
  let o = Object.values(data.orders)[0];
  assert.match(o.id, /^REQ-\d{8}-[A-Z0-9]{4}$/);
  assert.equal(w.localStorage.getItem("lab-draft:member"), null);
  assert.equal(Object.values(o.items)[0].status, "pending");
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  assert.equal(
    w.document.querySelector('[data-page="approve"] .nav-badge').textContent,
    "2",
  );
  data.orders.bulk = {
    id: "bulk",
    type: "drug",
    applicant: "member",
    applicantName: "成员",
    createdAt: Date.now(),
    revision: 1,
    items: Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        String(i),
        { id: String(i), name: "测试", status: "pending" },
      ]),
    ),
  };
  for (const cb of listeners) cb(snap(data));
  assert.equal(
    w.document.querySelector('[data-page="approve"] .nav-badge').textContent,
    "99+",
  );
  delete data.orders.bulk;
  for (const cb of listeners) cb(snap(data));
  nav("approve");
  set("[data-item]:nth-of-type(2) [name=decision]", "rejected");
  set("[data-item]:nth-of-type(2) [name=reason]", "先前理由");
  click(".approve-all");
  assert.equal(
    w.document.querySelector("[data-item]:nth-of-type(2) [name=reason]").value,
    "",
  );
  assert.ok(
    [...w.document.querySelectorAll('[name="decision"]')].every(
      (el) => el.value === "approved",
    ),
  );
  assert.ok(
    [...w.document.querySelectorAll(".reason-field")].every((el) => el.hidden),
  );
  set("[data-item]:nth-of-type(1) [name=decision]", "approved");
  set("[data-item]:nth-of-type(2) [name=decision]", "rejected");
  set("[data-item]:nth-of-type(2) [name=reason]", "不需要");
  let stale = Object.values(data.orders)[0];
  stale.revision++;
  for (const cb of listeners) cb(snap(data));
  assert.equal(
    w.document.querySelector("[data-item]:nth-of-type(2) [name=reason]").value,
    "不需要",
  );
  submit(".review");
  await modal();
  assert.match(w.document.querySelector("#toast").textContent, /已变化/);
  assert.equal(Object.values(stale.items)[0].status, "pending");
  nav("history");
  nav("approve");
  set("[data-item]:nth-of-type(1) [name=decision]", "approved");
  set("[data-item]:nth-of-type(2) [name=decision]", "rejected");
  set("[data-item]:nth-of-type(2) [name=reason]", "不需要");
  submit(".review");
  await modal();
  o = Object.values(data.orders)[0];
  assert.equal(Object.values(o.items)[0].status, "approved");
  assert.equal(o.buyer, "buyer");
  assert.equal(Object.values(o.items)[1].status, "rejected");
  assert.equal(Object.values(o.items)[1].reviewNote, "不需要");
  data.users.buyer2 = {
    name: "采购二",
    roles: { drugBuyer: true },
    password: "secret",
    version: 1,
    active: true,
  };
  data.users.wrongBuyer = {
    name: "送测人员",
    roles: { testBuyer: true },
    password: "secret",
    version: 1,
    active: true,
  };
  for (const cb of listeners) cb(snap(data));
  nav("history");
  click('[data-act="reassign"]');
  assert.equal(
    w.document.querySelector('#modal [name=buyer] option[value="wrongBuyer"]'),
    null,
  );
  data.orders[o.id].revision++;
  for (const cb of listeners) cb(snap(data));
  await modal({ buyer: "buyer2" });
  assert.equal(data.orders[o.id].buyer, "buyer");
  assert.match(w.document.querySelector("#toast").textContent, /状态已变化/);
  click('[data-act="reassign"]');
  await modal({ buyer: "buyer2" });
  assert.equal(data.orders[o.id].buyer, "buyer2");
  assert.equal(data.orders[o.id].revision, o.revision + 1);
  assert.ok(
    Object.values(data.logs).some(
      (l) => l.action === "改派采购人" && l.detail.includes("采购二"),
    ),
  );
  click('[data-act="reassign"]');
  await modal({ buyer: "buyer" });
  assert.equal(data.orders[o.id].buyer, "buyer");
  click("#logout");
  set("[name=name]", "采购");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  assert.equal(
    w.document.querySelector('[data-page="buy"] .nav-badge').textContent,
    "1",
  );
  nav("buy");
  assert.equal(w.document.querySelector('[data-act="reassign"]'), null);
  click("[data-act=payment]");
  await modal({ amount: "300", day: "2026-12-01" });
  click("[data-act=editpayment]");
  let concurrentPayment = Object.values(Object.values(data.orders)[0].items)[0];
  const paymentKey = Object.keys(concurrentPayment.payments)[0];
  concurrentPayment.payments[paymentKey].amount = 31000;
  for (const cb of listeners) cb(snap(data));
  await modal({ amount: "250", day: "2026-12-01" });
  assert.equal(
    Object.values(Object.values(data.orders)[0].items)[0].payments[paymentKey]
      .amount,
    31000,
  );
  assert.match(w.document.querySelector("#toast").textContent, /记录已变化/);
  concurrentPayment = Object.values(Object.values(data.orders)[0].items)[0];
  concurrentPayment.payments[paymentKey].amount = 30000;
  for (const cb of listeners) cb(snap(data));
  click("[data-act=done]");
  await modal();
  let item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(item.status, "done");
  data.orders[o.id].items.tempPending = {
    id: "tempPending",
    name: "待处理样品",
    spec: "规格",
    quantity: "1",
    vendor: "待定",
    status: "approved",
    reviewedAt: Date.now(),
  };
  for (const cb of listeners) cb(snap(data));
  assert.match(w.document.querySelector("#app").textContent, /待处理样品/);
  assert.doesNotMatch(w.document.querySelector("#app").textContent, /试剂二/);
  click('[data-buy-tab="completed"]');
  assert.doesNotMatch(
    w.document.querySelector("#app").textContent,
    /待处理样品/,
  );
  delete data.orders[o.id].items.tempPending;
  for (const cb of listeners) cb(snap(data));
  click("[data-act=refund]");
  await modal({ amount: "100", day: "2027-01-03", reason: "退货" });
  item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(Object.values(item.refunds)[0].amount, 10000);
  assert.match(w.document.querySelector(".item-amount").textContent, /200\.00/);
  assert.ok(
    Object.values(data.logs).some(
      (l) =>
        l.action === "记录退款" &&
        JSON.parse(l.detail).条目 === "试剂" &&
        JSON.parse(l.detail).金额 === "100.00",
    ),
  );
  click("[data-act=editpayment]");
  await modal({ amount: "50", day: "2026-12-01" });
  item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(Object.values(item.payments)[0].amount, 30000);
  assert.match(w.document.querySelector("#toast").textContent, /退款/);
  click("[data-act=removepayment]");
  await modal({ reason: "录入错误" });
  item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(Object.keys(item.payments).length, 1);
  assert.match(
    w.document.querySelector("#toast").textContent,
    /已办结条目至少保留一笔出账/,
  );
  // A completed item may still revoke one of several payments when refunds remain covered.
  item.payments.extra = { amount: 500, day: "2026-12-02" };
  for (const cb of listeners) cb(snap(data));
  const revokeExtra = w.document.querySelector(
    '[data-act="removepayment"][data-record="extra"]',
  );
  assert.ok(revokeExtra);
  revokeExtra.click();
  await modal({ reason: "重复录入" });
  item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(Object.keys(item.payments).length, 1);
  assert.equal(item.status, "done");
  nav("stats");
  assert.match(w.document.querySelector("#app").textContent, /300\.00/);
  click("#pick-month");
  await modal({ year: "2027", month: "01" });
  assert.equal(
    w.document.querySelector(".stats-display").textContent,
    "−¥100.00",
  );
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  data.orders.rejectOnly = {
    id: "rejectOnly",
    type: "drug",
    applicant: "member",
    applicantName: "成员",
    createdAt: Date.now(),
    revision: 1,
    items: {
      only: {
        id: "only",
        name: "仅驳回",
        spec: "规格",
        quantity: "1",
        vendor: "待定",
        status: "pending",
      },
    },
  };
  for (const cb of listeners) cb(snap(data));
  nav("approve");
  set('[data-item="only"] [name=decision]', "rejected");
  set('[data-item="only"] [name=reason]', "不需要");
  submit(".review");
  await modal();
  assert.equal(data.orders.rejectOnly.items.only.status, "rejected");
  assert.equal(data.orders.rejectOnly.buyer, "");
  nav("history");
  set("#history-query", "不存在的项目");
  assert.match(
    w.document.querySelector("#history-list").textContent,
    /没有找到/,
  );
  set("#history-query", "试剂二");
  set("#history-status", "rejected");
  assert.match(w.document.querySelector("#history-list").textContent, /试剂二/);
  data.orders[o.id].items[Object.keys(data.orders[o.id].items)[1]].name =
    "试剂二更新";
  for (const cb of listeners) cb(snap(data));
  assert.equal(w.document.querySelector("#history-query").value, "试剂二");
  assert.equal(w.document.querySelector("#history-status").value, "rejected");
  assert.match(
    w.document.querySelector("#history-list").textContent,
    /试剂二更新/,
  );
  nav("logs");
  set("#log-query", "不存在的日志");
  assert.match(w.document.querySelector("#log-list").textContent, /没有找到/);
  const beforeClear = clone(data);
  click("#clear-logs");
  click("#modal-cancel");
  await tick();
  assert.equal(JSON.stringify(data), JSON.stringify(beforeClear));
  click("#clear-logs");
  await modal();
  assert.equal(JSON.stringify(data.orders), JSON.stringify(beforeClear.orders));
  assert.equal(Object.keys(data.logs).length, 1);
  let clearEntry = Object.values(data.logs)[0];
  assert.equal(clearEntry.action, "清除日志");
  assert.equal(clearEntry.actor, "管理员");
  assert.equal(clearEntry.kind, "person");
  assert.match(clearEntry.detail, /清除了 \d+ 条日志/);
  assert.ok(clearEntry.at > 0);
  click("#clear-logs");
  await modal();
  assert.equal(Object.keys(data.logs).length, 1);
  assert.equal(Object.values(data.logs)[0].detail, "清除了 1 条日志");
  nav("people");
  assert.ok(
    w.document.querySelector('[data-person="toggle"][data-id="admin"]'),
  );
  assert.ok(w.document.querySelector('[data-person="roles"][data-id="admin"]'));
  assert.ok(
    w.document.querySelector('[data-person="delete"][data-id="admin"]'),
  );
  assert.doesNotMatch(
    w.document.querySelector("#app").textContent,
    /系统管理员/,
  );
  const nativeTimer = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...args) =>
    nativeTimer(fn, ms === 12000 ? 5 : ms, ...args);
  suspendTransactions = true;
  set('#adduser [name="name"]', "网络超时测试");
  submit("#adduser");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(
    w.document.querySelector("#toast").textContent,
    /网络超时，请检查连接后重试/,
  );
  assert.equal(w.document.querySelector("#network-warning").hidden, false);
  assert.match(
    w.document.querySelector("#network-warning").textContent,
    /结果可能已提交/,
  );
  assert.equal(suspendedUpdate(clone(data)), undefined);
  releaseSuspended({ committed: false, snapshot: snap(data) });
  suspendTransactions = false;
  submit("#adduser");
  await tick();
  assert.ok(Object.values(data.users).some((u) => u.name === "网络超时测试"));
  w.setTimeout = nativeTimer;
  click('[data-person="toggle"][data-id="admin"]');
  await tick();
  assert.match(
    w.document.querySelector("#toast").textContent,
    /该账号暂不支持修改/,
  );
  const testUserId = Object.entries(data.users).find(
    ([, u]) => u.name === "网络超时测试",
  )[0];
  click(`[data-person="toggle"][data-id="${testUserId}"]`);
  await modal();
  assert.ok(
    Object.values(data.logs).some(
      (l) =>
        l.kind === "person" &&
        l.action === "停用" &&
        l.detail === "网络超时测试",
    ),
  );
  click(`[data-person="toggle"][data-id="${testUserId}"]`);
  await modal();
  assert.ok(
    Object.values(data.logs).some(
      (l) => l.kind === "person" && l.action === "启用",
    ),
  );
  click(`[data-person="reset"][data-id="${testUserId}"]`);
  await modal();
  assert.ok(
    Object.values(data.logs).some(
      (l) => l.kind === "person" && l.action === "重置口令",
    ),
  );
  click(`[data-person="delete"][data-id="${testUserId}"]`);
  await modal();
  assert.ok(
    Object.values(data.logs).some(
      (l) => l.kind === "person" && l.action === "删除",
    ),
  );
  click('[data-person="roles"][data-id="member"]');
  assert.ok(w.document.querySelector("#modal[open]"));
  w.document.querySelector('#modal [name="drugBuyer"]').checked = true;
  w.document.querySelector('#modal [name="approver"]').checked = true;
  await modal();
  assert.equal(data.users.member.roles.drugBuyer, true);
  click('[data-person="roles"][data-id="member"]');
  w.document.querySelector('#modal [name="drugBuyer"]').checked = false;
  click("#modal-cancel");
  await tick();
  assert.equal(data.users.member.roles.drugBuyer, true);
  click("#logout");
  set("[name=name]", "成员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("mine");
  click('[data-mine-tab="ended"]');
  const repeatSelector = `[data-act="copy"][data-o="${o.id}"][data-i="${Object.keys(data.orders[o.id].items)[0]}"]`;
  assert.ok(w.document.querySelector(repeatSelector));
  assert.match(
    w.document.querySelector(repeatSelector).textContent,
    /再来一单/,
  );
  click(repeatSelector);
  assert.equal(w.location.hash, "#/new");
  assert.equal(w.document.querySelector('.draft [name="name"]').value, "试剂");
  assert.ok(w.localStorage.getItem("lab-draft:member"));
  nav("logs");
  assert.equal(w.document.querySelector("#clear-logs"), null);
  assert.doesNotMatch(
    w.document.querySelector("#log-list").textContent,
    /清除日志/,
  );
  click("#logout");
  assert.equal(w.localStorage.getItem("lab-draft:member"), null);
  data.users.fresh = {
    name: "新成员",
    roles: {},
    password: "",
    version: 1,
    active: true,
  };
  for (const cb of listeners) cb(snap(data));
  set("[name=name]", "新成员");
  assert.equal(w.document.querySelector("#login-confirm").hidden, false);
  set("[name=password]", "abcdef");
  set("[name=confirm]", "abcdef");
  submit("#login");
  await tick();
  assert.equal(data.users.fresh.password, "abcdef");
  assert.ok(
    Object.values(data.logs).some(
      (l) => l.action === "设置口令" && l.actor === "新成员",
    ),
  );
  assert.ok(!JSON.stringify(data.logs).includes("abcdef"));

  // A restore must abort if data changes after the pre-restore backup is downloaded.
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  const oldBackup = clone(data);
  oldBackup.users.member.version = 1;
  data.users.member.version = 8;
  for (const cb of listeners) cb(snap(data));
  w.URL.createObjectURL = () => "blob:mock";
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = () => {};
  const selectBackup = () => {
    const input = w.document.querySelector("#restore");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        {
          text: async () =>
            JSON.stringify({
              format: "lab-procurement-v1",
              exportedAt: "2026-01-01",
              data: oldBackup,
            }),
        },
      ],
    });
  };
  nav("backup");
  assert.ok(w.document.querySelector("#resetbtn"));
  selectBackup();
  click("#restorebtn");
  await tick();
  await modal();
  data.newDuringRestore = { important: true };
  for (const cb of listeners) cb(snap(data));
  await modal();
  assert.equal(data.newDuringRestore.important, true);
  assert.match(
    w.document.querySelector("#toast").textContent,
    /数据可能已变化/,
  );
  nav("backup");
  selectBackup();
  click("#restorebtn");
  await tick();
  await modal();
  await modal();
  assert.equal(data.users.member.version, 9);
  assert.equal(data.newDuringRestore, undefined);
  assert.ok(Object.values(data.logs).some((l) => l.action === "恢复备份"));
  const realTimeout = w.setTimeout,
    realClear = w.clearTimeout;
  let timers = new Map(),
    nextTimer = 0;
  w.setTimeout = (fn, ms) => {
    const id = ++nextTimer;
    timers.set(id, fn);
    return id;
  };
  w.clearTimeout = (id) => timers.delete(id);
  set("[name=name]", "不存在");
  submit("#login");
  const oldToastTimer = nextTimer;
  set("[name=name]", "管理员");
  set("[name=password]", "错误口令");
  submit("#login");
  assert.equal(timers.has(oldToastTimer), false);
  assert.equal(
    w.document.querySelector("#toast").textContent,
    "姓名或口令不正确",
  );
  timers.get(nextTimer)();
  assert.equal(w.document.querySelector("#toast").style.display, "none");
  w.setTimeout = realTimeout;
  w.clearTimeout = realClear;
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("backup");
  const usersBeforeReset = Object.keys(data.users).length;
  click("#resetbtn");
  await modal({ confirm: "重置" });
  assert.equal(Object.keys(data.orders).length, 0);
  assert.equal(Object.keys(data.logs).length, 0);
  assert.equal(Object.keys(data.users).length, usersBeforeReset);
  connectionCallback(snap(false));
  assert.equal(w.document.querySelector("#network-warning").hidden, false);
  connectionCallback(snap(true));
  assert.equal(w.document.querySelector("#network-warning").hidden, true);

  // --- 记账落操作人快照：改派后统计仍归属原采购人 ---
  const pad2 = (n) => String(n).padStart(2, "0");
  const nowDate = new Date();
  const dayNow = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
  data.orders.snap = {
    id: "snap",
    type: "drug",
    applicant: "member",
    applicantName: "成员",
    createdAt: Date.now(),
    revision: 1,
    buyer: "buyer2",
    items: {
      it: {
        id: "it",
        name: "归属试剂",
        spec: "100g",
        quantity: "1",
        vendor: "待定",
        status: "approved",
        reviewedAt: Date.now(),
      },
    },
  };
  for (const cb of listeners) cb(snap(data));
  click("#logout");
  set("[name=name]", "采购二");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("buy");
  assert.ok(w.document.querySelector('[data-act="cancel"]'));
  click('[data-act="payment"]');
  await modal({ amount: "300", day: dayNow });
  let snapItem = data.orders.snap.items.it;
  const snapPayment = Object.values(snapItem.payments)[0];
  assert.equal(snapPayment.by, "buyer2");
  assert.equal(snapPayment.byName, "采购二");
  assert.ok(w.document.querySelector('[data-act="refund"]'));
  assert.equal(w.document.querySelector('[data-act="cancel"]'), null);
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("history");
  set("#history-query", "");
  set("#history-status", "");
  click('[data-act="reassign"]');
  await modal({ buyer: "buyer" });
  assert.equal(data.orders.snap.buyer, "buyer");
  click("#logout");
  set("[name=name]", "采购二");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("stats");
  click('[data-quick-month=""]');
  assert.match(w.document.querySelector("#app").textContent, /300\.00/);
  click("#logout");
  set("[name=name]", "采购");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("stats");
  assert.doesNotMatch(w.document.querySelector("#app").textContent, /300\.00/);

  // --- approved 已出账可退款，净额为 0 后可取消采购 ---
  nav("buy");
  click('[data-act="refund"]');
  await modal({ amount: "300", day: dayNow, reason: "退货" });
  snapItem = data.orders.snap.items.it;
  assert.equal(snapItem.status, "approved");
  assert.equal(Object.keys(snapItem.refunds).length, 1);
  assert.equal(Object.values(snapItem.refunds)[0].by, "buyer");
  assert.equal(Object.values(snapItem.refunds)[0].byName, "采购");
  assert.equal(w.document.querySelector('[data-act="done"]').textContent, "办结");
  assert.ok(w.document.querySelector('[data-act="cancel"]'));
  click('[data-act="cancel"]');
  await modal({ reason: "退货取消" });
  assert.equal(data.orders.snap.items.it.status, "cancelled");
  assert.equal(data.orders.snap.items.it.cancelNote, "退货取消");

  // --- CSV 金额保留两位小数 ---
  nav("stats");
  const RealBlob = w.Blob;
  let csvText = "";
  w.Blob = function (parts, options) {
    csvText = String(parts[0]);
    return new RealBlob(parts, options);
  };
  click("#csv");
  w.Blob = RealBlob;
  assert.match(csvText, /"-300\.00"/);

  // --- 全部申请按状态筛选只显示匹配条目 ---
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  data.orders.mixed = {
    id: "mixed",
    type: "drug",
    applicant: "member",
    applicantName: "成员",
    createdAt: Date.now(),
    revision: 1,
    buyer: "buyer",
    items: {
      a: {
        id: "a",
        name: "已完成条目",
        spec: "规格",
        quantity: "1",
        vendor: "待定",
        status: "done",
        reviewedAt: Date.now(),
        doneAt: Date.now(),
        payments: { legacy: { amount: 1200, day: dayNow } },
      },
      b: {
        id: "b",
        name: "驳回条目",
        spec: "规格",
        quantity: "1",
        vendor: "待定",
        status: "rejected",
        reviewedAt: Date.now(),
        reviewNote: "不需要",
      },
    },
  };
  for (const cb of listeners) cb(snap(data));
  nav("history");
  set("#history-query", "");
  set("#history-status", "");
  assert.match(w.document.querySelector("#history-list").textContent, /已完成条目/);
  assert.match(w.document.querySelector("#history-list").textContent, /驳回条目/);
  set("#history-status", "rejected");
  assert.match(w.document.querySelector("#history-list").textContent, /驳回条目/);
  assert.doesNotMatch(
    w.document.querySelector("#history-list").textContent,
    /已完成条目/,
  );
  set("#history-status", "");
  assert.match(w.document.querySelector("#history-list").textContent, /已完成条目/);

  // Legacy records without a snapshot fall back to the order buyer, and amounts keep
  // two decimals (12.00 rather than 12).
  nav("stats");
  click('[data-quick-month=""]');
  let legacyCsv = "";
  const BlobAgain = w.Blob;
  w.Blob = function (parts, options) {
    legacyCsv = String(parts[0]);
    return new BlobAgain(parts, options);
  };
  click("#csv");
  w.Blob = BlobAgain;
  assert.match(legacyCsv, /"采购","12\.00"/);

  // --- 代记账：归属仍是该单采购人，`by` 只记操作人，CSV 单列记账人 ---
  data.orders.ownerTest = {
    id: "ownerTest",
    type: "drug",
    applicant: "member",
    applicantName: "成员",
    createdAt: Date.now(),
    revision: 1,
    buyer: "buyer",
    items: {
      it: {
        id: "it",
        name: "代记账条目",
        spec: "规格",
        quantity: "1",
        vendor: "待定",
        status: "approved",
        reviewedAt: Date.now(),
      },
    },
  };
  for (const cb of listeners) cb(snap(data));
  nav("buy");
  click('[data-act="payment"]');
  await modal({ amount: "100", day: dayNow });
  const ownerRec = Object.values(data.orders.ownerTest.items.it.payments)[0];
  assert.equal(ownerRec.owner, "buyer");
  assert.equal(ownerRec.ownerName, "采购");
  assert.equal(ownerRec.by, "admin");
  assert.equal(ownerRec.byName, "管理员");
  click('[data-act="extra"][data-o="ownerTest"]');
  await modal({ amount: "20", day: dayNow, reason: "运费" });
  const ownerExtra = Object.values(data.orders.ownerTest.extras)[0];
  assert.equal(ownerExtra.owner, "buyer");
  assert.equal(ownerExtra.ownerName, "采购");
  assert.equal(ownerExtra.by, "admin");
  nav("stats");
  click('[data-quick-month=""]');
  assert.match(w.document.querySelector("#app").textContent, /100\.00/);
  let ownerCsv = "";
  const BlobOwner = w.Blob;
  w.Blob = function (parts, options) {
    ownerCsv = String(parts[0]);
    return new BlobOwner(parts, options);
  };
  click("#csv");
  w.Blob = BlobOwner;
  assert.match(ownerCsv, /"采购","100\.00","管理员"/);
  click("#logout");
  set("[name=name]", "采购");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("stats");
  assert.match(w.document.querySelector("#app").textContent, /100\.00/);

  // --- 已取消条目的账务记录只读：界面不渲染按钮，事务内也拦截 ---
  nav("buy");
  click('[data-buy-tab="completed"]');
  const snapCard = [...w.document.querySelectorAll("#buy-list article")].find((a) =>
    a.textContent.includes("归属试剂"),
  );
  assert.ok(snapCard);
  for (const act of [
    "editpayment",
    "removepayment",
    "editrefund",
    "removerefund",
  ])
    assert.equal(snapCard.querySelector(`[data-act="${act}"]`), null, act);
  const cancelledRefund = Object.keys(data.orders.snap.items.it.refunds)[0];
  const inject = (act) => {
    const btn = w.document.createElement("button");
    btn.dataset.act = act;
    btn.dataset.o = "snap";
    btn.dataset.i = "it";
    btn.dataset.record = cancelledRefund;
    snapCard.appendChild(btn);
    btn.click();
  };
  inject("removerefund");
  await tick();
  await modal({ reason: "尝试绕过界面" });
  await tick();
  assert.match(
    w.document.querySelector("#toast").textContent,
    /已取消条目不可修改账务/,
  );
  assert.equal(Object.keys(data.orders.snap.items.it.refunds).length, 1);
  inject("editrefund");
  await tick();
  await modal({ amount: "50" });
  await tick();
  assert.equal(
    Object.values(data.orders.snap.items.it.refunds)[0].amount,
    30000,
  );
  assert.match(
    w.document.querySelector("#toast").textContent,
    /已取消条目不可修改账务/,
  );

  // --- 统计月份与列表筛选不跨用户残留 ---
  click("#logout");
  set("[name=name]", "成员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("stats");
  click("#pick-month");
  await modal({ year: "2027", month: "01" });
  assert.equal(
    w.document.querySelector(".month-label").textContent,
    "2027 年 1 月",
  );
  nav("history");
  set("#history-query", "残留关键词");
  set("#history-status", "rejected");
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("stats");
  const todayDate = new Date();
  assert.equal(
    w.document.querySelector(".month-label").textContent,
    `${todayDate.getFullYear()} 年 ${todayDate.getMonth() + 1} 月`,
  );
  nav("history");
  assert.equal(w.document.querySelector("#history-query").value, "");
  assert.equal(w.document.querySelector("#history-status").value, "");

  console.log(
    "草稿、路由、审批、改派、账务、归属、退货退款、只读防绕过、筛选重置、日志、断网和备份检查通过",
  );
  w.close();
})().catch((e) => {
  console.error(e);
  w.close();
  process.exitCode = 1;
});

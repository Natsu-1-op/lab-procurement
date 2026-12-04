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
        listeners.push(cb);
        queueMicrotask(() => cb(snap(data)));
      },
      async transaction(update) {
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
  '<header><div id="who"></div><nav id="nav"></nav></header><main id="app"></main><div id="toast"></div><dialog id="modal"></dialog>',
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
  set("[name=name]", "成员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  set(".draft [name=name]", "试剂");
  set(".draft [name=spec]", "500g");
  set(".draft [name=quantity]", "2瓶");
  set(".draft [name=vendor]", "待定");
  click("#add");
  set(".draft:nth-of-type(2) [name=name]", "试剂二");
  set(".draft:nth-of-type(2) [name=spec]", "100g");
  set(".draft:nth-of-type(2) [name=quantity]", "1瓶");
  set(".draft:nth-of-type(2) [name=vendor]", "待定");
  submit("#new");
  await tick();
  let o = Object.values(data.orders)[0];
  assert.match(o.id, /^REQ-\d{8}-[A-Z0-9]{4}$/);
  assert.equal(Object.values(o.items)[0].status, "pending");
  click("#logout");
  set("[name=name]", "管理员");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("approve");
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
  click("#logout");
  set("[name=name]", "采购");
  set("[name=password]", "secret");
  submit("#login");
  await tick();
  nav("buy");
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
  click("[data-act=refund]");
  await modal({ amount: "100", day: "2027-01-03", reason: "退货" });
  item = Object.values(Object.values(data.orders)[0].items)[0];
  assert.equal(Object.values(item.refunds)[0].amount, 10000);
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
  nav("logs");
  assert.equal(w.document.querySelector("#clear-logs"), null);
  assert.doesNotMatch(
    w.document.querySelector("#log-list").textContent,
    /清除日志/,
  );
  click("#logout");
  data.users.fresh = {
    name: "新成员",
    roles: {},
    password: "",
    version: 1,
    active: true,
  };
  for (const cb of listeners) cb(snap(data));
  set("[name=name]", "新成员");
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
  console.log("申请、审批、指派、出账、办结、退款和金额约束检查通过");
  w.close();
})().catch((e) => {
  console.error(e);
  w.close();
  process.exitCode = 1;
});

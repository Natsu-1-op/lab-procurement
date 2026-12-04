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
  nav("people");
  click('[data-person="roles"][data-id="member"]');
  assert.ok(w.document.querySelector("#modal[open]"));
  w.document.querySelector('#modal [name="drugBuyer"]').checked = true;
  await modal();
  assert.equal(data.users.member.roles.drugBuyer, true);
  click('[data-person="roles"][data-id="member"]');
  w.document.querySelector('#modal [name="drugBuyer"]').checked = false;
  click("#modal-cancel");
  await tick();
  assert.equal(data.users.member.roles.drugBuyer, true);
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
  console.log("申请、审批、指派、出账、办结、退款和金额约束检查通过");
  w.close();
})().catch((e) => {
  console.error(e);
  w.close();
  process.exitCode = 1;
});

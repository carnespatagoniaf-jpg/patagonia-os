// Ejecutar solo contra una base PostgreSQL local descartable con la migración 301.
// PG_MODULE_PATH permite instalar pg fuera del repositorio: npm install --prefix <temporal> pg@8.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { Client } = require(process.env.PG_MODULE_PATH || "pg");
const { processPosFiscalTasks } = require(path.resolve(__dirname, "../../supabase/functions/arca-invoice/pos-fiscal-worker.ts"));

const host = process.env.PGHOST || "127.0.0.1";
const database = process.env.PGDATABASE || "patagonia_facturas_local3";
if (!["127.0.0.1", "localhost"].includes(host) || !database.startsWith("patagonia_facturas_local")) {
  throw new Error("Esta prueba solo usa una base local descartable patagonia_facturas_local*.");
}
const options = { host, port: Number(process.env.PGPORT || 55433), user: process.env.PGUSER || "postgres", database };
const company = randomUUID(), branch = randomUUID(), user = randomUUID(), product = randomUUID(), account = randomUUID();
const otherCompany = randomUUID(), otherBranch = randomUUID(), otherUser = randomUUID(), otherProduct = randomUUID(), otherAccount = randomUUID();
let shift;

async function client(role, sub = "") {
  const db = new Client(options);
  await db.connect();
  await db.query("select set_config('request.jwt.claim.role',$1,false),set_config('request.jwt.claim.sub',$2,false)", [role, sub]);
  return db;
}

async function setup(db) {
  await db.query("insert into companies(id,name,client_number,plan,features) values($1,'Prueba fiscal local',930101,'full','{}'),($2,'Supermercado local',930102,'full','{sistema_supermercado}')", [company, otherCompany]);
  await db.query("insert into branches(id,company_id,name) values($1,$2,'Centro'),($3,$4,'Centro')", [branch, company, otherBranch, otherCompany]);
  await db.query("insert into auth.users(id,email) values($1,$2),($3,$4)", [user, `${user}@local.invalid`, otherUser, `${otherUser}@local.invalid`]);
  await db.query("insert into profiles(id,company_id,branch_id,full_name,role) values($1,$2,$3,'Dueño','owner'),($4,$5,$6,'Dueño','owner')", [user, company, branch, otherUser, otherCompany, otherBranch]);
  await db.query("insert into products(id,company_id,code,name,unit,cost,price_retail) values($1,$2,'1','Asado','kg',100,200),($3,$4,'1','Arroz','unit',100,200)", [product, company, otherProduct, otherCompany]);
  await db.query("insert into treasury_accounts(id,company_id,name,payment_method) values($1,$2,'Efectivo','cash'),($3,$4,'Efectivo','cash')", [account, company, otherAccount, otherCompany]);
  await db.query("insert into company_fiscal_settings(company_id,cuit,business_name,tax_condition,point_of_sale,enabled) values($1,'20123456786','Carnicería de prueba','monotributo',1,true)", [company]);
  const opened = await db.query("select public.open_pos_shift($1,0) as shift", [branch]);
  shift = opened.rows[0].shift.id;
}

async function sale(db, key = randomUUID(), fiscal = true) {
  const items = [{ product_id: product, quantity: 1 }];
  const payments = [{ account_id: account, amount: 200 }];
  const args = [branch, JSON.stringify(items), JSON.stringify(payments), shift, 0, 0, key];
  const sql = fiscal
    ? "select public.create_pos_sale_with_fiscal($1,$2,$3,$4,$5,$6,$7,$8) as result"
    : "select public.create_pos_sale($1,$2,$3,$4,$5,$6,$7) as result";
  if (fiscal) args.push(JSON.stringify({ wanted: true, customerCondition: "consumidor_final", doc: "12345678", name: "Ana" }));
  return (await db.query(sql, args)).rows[0].result.sale_id;
}

function worker(db, mode, counts) {
  return {
    claim: async (limit) => (await db.query("select * from public.claim_pos_fiscal_tasks($1)", [limit])).rows,
    ensure: async (task) => (await db.query("select public.ensure_pos_fiscal_invoice($1,$2) as result", [task.id, task.claim_token])).rows[0].result,
    finish: async (task, status, error) => { await db.query("select public.finish_pos_fiscal_task($1,$2,$3,$4)", [task.id, task.claim_token, status, error]); },
    authorize: async (companyId, invoiceId) => {
      assert.equal(companyId, company);
      const inv = (await db.query("select * from invoices where id=$1 and company_id=$2", [invoiceId, companyId])).rows[0];
      assert.ok(inv);
      if (inv.status !== "pendiente") return { id: invoiceId, status: inv.status, message: inv.error_message };
      const voided = (await db.query("select voided_at from pos_sales where id=$1", [inv.pos_sale_id])).rows[0].voided_at;
      if (voided) {
        await db.query("update invoices set status='rechazada',error_message='Venta anulada' where id=$1", [invoiceId]);
        return { id: invoiceId, status: "rechazada", message: "Venta anulada" };
      }
      if (mode === "unavailable") return { id: invoiceId, status: "pendiente", message: "ARCA no disponible" };
      if (mode === "reject") {
        counts.requests++;
        await db.query("update invoices set status='rechazada',error_message='Documento rechazado' where id=$1", [invoiceId]);
        return { id: invoiceId, status: "rechazada", message: "Documento rechazado" };
      }
      const next = inv.pending_number ?? (await db.query(
        "select coalesce(max(number),0)+1 as n from invoices where company_id=$1 and voucher_type=$2 and point_of_sale=$3",
        [companyId, inv.voucher_type, inv.point_of_sale]
      )).rows[0].n;
      if (mode === "lost" && !inv.pending_number) {
        counts.requests++;
        await db.query("update invoices set pending_number=$2,error_message='Respuesta perdida' where id=$1", [invoiceId, next]);
        return { id: invoiceId, status: "pendiente", message: "Respuesta perdida" };
      }
      if (inv.pending_number) counts.consults++;
      else counts.requests++;
      await db.query("update invoices set status='autorizada',number=$2,cae='12345678901234',cae_due=current_date+10,pending_number=null,error_message=null where id=$1", [invoiceId, next]);
      return { id: invoiceId, status: "autorizada", message: null };
    }
  };
}

async function state(db, saleId) {
  const s = (await db.query("select count(*)::int n from pos_sales where id=$1", [saleId])).rows[0].n;
  const payments = (await db.query("select count(*)::int n from pos_sale_payments where sale_id=$1", [saleId])).rows[0].n;
  const stock = (await db.query("select count(*)::int n from inventory_movements where reference_type='pos_sale' and reference_id=$1", [saleId])).rows[0].n;
  const task = (await db.query("select * from pos_fiscal_tasks where sale_id=$1", [saleId])).rows[0];
  const invoices = (await db.query("select * from invoices where pos_sale_id=$1 and kind='factura' order by created_at", [saleId])).rows;
  return { s, payments, stock, task, invoices };
}

(async () => {
  const db = await client("authenticated", user);
  const service1 = await client("service_role");
  const service2 = await client("service_role");
  try {
    await setup(db);
    const key = randomUUID();
    const saleId = await sale(db, key);
    assert.equal(await sale(db, key), saleId, "respuesta de venta perdida");
    let row = await state(db, saleId);
    assert.deepEqual([row.s, row.payments, row.stock, row.task.customer_doc, row.invoices.length], [1, 1, 1, "12345678", 0]);
    const count = { requests: 0, consults: 0 };
    await Promise.all([processPosFiscalTasks(worker(service1, "normal", count)), processPosFiscalTasks(worker(service2, "normal", count))]);
    row = await state(db, saleId);
    assert.equal(row.task.status, "autorizada");
    assert.equal(row.invoices.length, 1);
    assert.deepEqual(count, { requests: 1, consults: 0 });

    const plain = await sale(db, randomUUID(), false);
    assert.equal((await state(db, plain)).task, undefined, "venta sin factura");

    const unavailable = await sale(db);
    const unavailableCount = { requests: 0, consults: 0 };
    await processPosFiscalTasks(worker(service1, "unavailable", unavailableCount));
    row = await state(db, unavailable);
    assert.equal(row.task.status, "factura_pendiente");
    assert.equal(row.invoices.length, 1);
    await db.query("update pos_fiscal_tasks set next_attempt_at=now()-interval '1 minute' where sale_id=$1", [unavailable]);
    await processPosFiscalTasks(worker(service2, "normal", unavailableCount));
    row = await state(db, unavailable);
    assert.equal(row.task.status, "autorizada");
    assert.equal(row.invoices.length, 1);

    const lost = await sale(db);
    const lostCount = { requests: 0, consults: 0 };
    await processPosFiscalTasks(worker(service1, "lost", lostCount));
    row = await state(db, lost);
    assert.equal(row.task.status, "factura_pendiente");
    assert.ok(row.invoices[0].pending_number);
    await db.query("update pos_fiscal_tasks set next_attempt_at=now()-interval '1 minute' where sale_id=$1", [lost]);
    await processPosFiscalTasks(worker(service2, "normal", lostCount));
    row = await state(db, lost);
    assert.equal(row.task.status, "autorizada");
    assert.equal(row.invoices.length, 1);
    assert.deepEqual(lostCount, { requests: 1, consults: 1 });

    const crashed = await sale(db);
    const claim = (await service1.query("select * from claim_pos_fiscal_tasks(1)")).rows[0];
    assert.equal(claim.sale_id, crashed);
    await service1.query("select ensure_pos_fiscal_invoice($1,$2)", [claim.id, claim.claim_token]);
    await service1.query("update pos_fiscal_tasks set claimed_at=now()-interval '6 minutes' where id=$1", [claim.id]);
    await processPosFiscalTasks(worker(service2, "normal", { requests: 0, consults: 0 }));
    row = await state(db, crashed);
    assert.equal(row.task.status, "autorizada");
    assert.equal(row.invoices.length, 1);

    const rejected = await sale(db);
    await processPosFiscalTasks(worker(service1, "reject", { requests: 0, consults: 0 }));
    row = await state(db, rejected);
    assert.equal(row.task.status, "rechazada");
    assert.match(row.task.error_message, /Documento rechazado/);
    await processPosFiscalTasks(worker(service2, "normal", { requests: 0, consults: 0 }));
    assert.equal((await state(db, rejected)).invoices.length, 1, "no reintenta rechazo");
    await db.query("select correct_pos_fiscal_task($1,'consumidor_final','12345678','Ana corregida')", [row.task.id]);
    await processPosFiscalTasks(worker(service1, "normal", { requests: 0, consults: 0 }));
    row = await state(db, rejected);
    assert.equal(row.task.status, "autorizada");
    assert.equal(row.invoices.filter((inv) => inv.status === "autorizada").length, 1);

    const voidSale = await sale(db);
    await db.query("update pos_sales set voided_at=now() where id=$1", [voidSale]);
    await processPosFiscalTasks(worker(service1, "normal", { requests: 0, consults: 0 }));
    row = await state(db, voidSale);
    assert.equal(row.task.status, "rechazada");
    assert.equal(row.invoices.length, 0);

    const switched = await sale(db);
    await db.query("update companies set features='{sistema_supermercado}' where id=$1", [company]);
    const skipped = await processPosFiscalTasks(worker(service1, "normal", { requests: 0, consults: 0 }));
    assert.equal(skipped.results.length, 0, "no procesa empresas fuera del sistema de carnicerías");
    assert.equal((await state(db, switched)).invoices.length, 0);
    await db.query("update companies set features='{}' where id=$1", [company]);
    await processPosFiscalTasks(worker(service1, "normal", { requests: 0, consults: 0 }));
    assert.equal((await state(db, switched)).task.status, "autorizada");

    console.log("WORKER_INTEGRATION_OK: venta, reintentos, concurrencia, caída, rechazo y anulación");
  } finally {
    await Promise.all([db.end(), service1.end(), service2.end()]);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

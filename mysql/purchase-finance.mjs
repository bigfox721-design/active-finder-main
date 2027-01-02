import { randomUUID } from "node:crypto";
import { check } from "./permissions.mjs";
import {
  allocateNumber,
  audit,
  branchFor,
  buyers,
  finance,
  cents,
  money,
  date,
  quantity,
  lockOrder,
  requireValue,
  text,
  notifyPurchase,
} from "./purchase-common.mjs";

const mimeTypes = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
function validFile(bytes, mime) {
  if (mime === "application/pdf") return bytes.subarray(0, 5).toString() === "%PDF-";
  if (mime === "image/jpeg") return bytes.subarray(0, 3).toString("hex") === "ffd8ff";
  if (mime === "image/png") return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  return (
    mime === "image/webp" &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  );
}
async function storeDocument(db, po, input, proforma = false) {
  const bucket = proforma ? "proforma-invoices" : "supplier-invoices";
  const prefix = po.branch_id + "/" + po.id + "/";
  const path = input.p_document_path ?? input.p_proforma_url;
  if (input.p_content_base64 == null) {
    requireValue(
      typeof path === "string" &&
        path.startsWith(prefix) &&
        /^[a-zA-Z0-9_-]+\.(pdf|jpg|jpeg|png|webp)$/i.test(path.slice(prefix.length)),
      "Document must belong to this purchase order",
    );
    const [[file]] = await db.execute(
      "SELECT mime,content FROM app_files WHERE bucket=? AND path=? FOR UPDATE",
      [bucket, path],
    );
    requireValue(
      file && (!proforma || file.mime === "application/pdf") && validFile(file.content, file.mime),
      "Document missing or invalid",
    );
    return path;
  }
  requireValue(
    typeof input.p_content_base64 === "string" && input.p_content_base64.length <= 12000000,
    "Document too large",
  );
  const content = input.p_content_base64.replace(/^data:[^,]+;base64,/, "");
  requireValue(
    /^[a-zA-Z0-9+/]+={0,2}$/.test(content) && content.length % 4 === 0,
    "Invalid base64 document",
  );
  const bytes = Buffer.from(content, "base64");
  const mime = input.p_mime_type ?? "application/pdf";
  requireValue(
    bytes.length > 0 &&
      bytes.length <= 8 * 1024 * 1024 &&
      (!proforma || mime === "application/pdf") &&
      validFile(bytes, mime),
    "Invalid document type or size",
  );
  const key = prefix + randomUUID() + "." + mimeTypes[mime];
  await db.execute("INSERT INTO app_files (bucket,path,mime,content) VALUES (?,?,?,?)", [
    bucket,
    key,
    mime,
    bytes,
  ]);
  return key;
}
async function invoiceValue(db, po, input) {
  const tax = cents(input.p_tax_percent ?? 0, true);
  requireValue(tax <= 10000, "Tax must be between 0 and 100");
  let subtotal;
  if (po.raw_material_id) {
    subtotal = cents(input.p_unit_price) * po.quantity;
  } else {
    const [lines] = await db.execute(
      "SELECT id,quantity FROM purchase_order_items WHERE purchase_order_id=? FOR UPDATE",
      [po.id],
    );
    requireValue(lines.length > 0, "Order has no materials");
    if (input.p_lines) {
      requireValue(
        Array.isArray(input.p_lines) && input.p_lines.length === lines.length,
        "Provide a unit price for every material",
      );
      subtotal = lines.reduce((sum, item) => {
        const price = input.p_lines.find((l) => l.item_id === item.id);
        requireValue(price, "Missing material price");
        return sum + cents(price.unit_price) * item.quantity;
      }, 0);
    } else if (input.p_total_amount !== undefined) {
      return cents(input.p_total_amount);
    } else {
      subtotal = cents(input.p_unit_price) * lines.reduce((sum, l) => sum + l.quantity, 0);
    }
  }
  const total = Number((BigInt(subtotal) * BigInt(10000 + tax) + 5000n) / 10000n);
  requireValue(Number.isSafeInteger(total) && total > 0 && total < 1e14, "Invalid invoice total");
  return total;
}
export async function uploadProforma(db, user, input) {
  const branch = branchFor(user, buyers, input.p_branch_id);
  const po = await lockOrder(db, branch, input.p_po_id);
  requireValue(
    ["draft", "ordered", "sent", "proforma_uploaded"].includes(po.status) &&
      ["pending", "rejected"].includes(po.payment_status) &&
      !Number(po.payment_amount) &&
      !po.received_qty,
    "Proforma cannot be changed at this stage",
  );
  const [[bill]] = await db.execute(
    "SELECT id FROM purchase_bills WHERE purchase_order_id=? AND voided_at IS NULL LIMIT 1",
    [po.id],
  );
  const [[receipt]] = await db.execute(
    "SELECT id FROM raw_material_receipts WHERE purchase_order_id=? AND status<>'cancelled' LIMIT 1",
    [po.id],
  );
  requireValue(!bill && !receipt, "Order already has a bill or receipt");
  const number = text(input.p_proforma_number, 120),
    issued = date(input.p_proforma_date);
  requireValue(number, "Proforma number required");
  const total = await invoiceValue(db, po, input);
  requireValue(Number.isSafeInteger(total) && total > 0 && total < 1e14, "Invalid invoice total");
  const [[{ version }]] = await db.execute(
    "SELECT COALESCE(MAX(version),0) version FROM purchase_proformas WHERE purchase_order_id=?",
    [po.id],
  );
  if (input.p_expected_version !== undefined)
    requireValue(input.p_expected_version === version, "A newer proforma has been uploaded");
  const key = await storeDocument(db, po, input, true);
  const id = randomUUID();
  await db.execute(
    "INSERT INTO purchase_proformas (id,branch_id,purchase_order_id,version,invoice_number,invoice_date,total_amount,document_path,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)",
    [id, branch, po.id, version + 1, number, issued, money(total), key, user.id],
  );
  await db.execute(
    `UPDATE purchase_orders SET proforma_invoice_number=?,proforma_invoice_date=?,proforma_invoice_url=?,proforma_uploaded_at=UTC_TIMESTAMP(6),proforma_uploaded_by=?,
    unit_price=?,tax_percent=?,total_amount=?,expected_delivery_date=?,notes=COALESCE(?,notes),status='proforma_uploaded',payment_status='pending',
    payment_rejection_reason=NULL,updated_at=UTC_TIMESTAMP(6) WHERE id=?`,
    [
      number,
      issued,
      key,
      user.id,
      money(cents(input.p_unit_price ?? 0, true)),
      money(cents(input.p_tax_percent ?? 0, true)),
      money(total),
      input.p_expected_delivery_date
        ? date(input.p_expected_delivery_date)
        : po.expected_delivery_date,
      text(input.p_notes),
      po.id,
    ],
  );
  const result = {
    success: true,
    po_id: po.id,
    proforma_id: id,
    version: version + 1,
    total_amount: total / 100,
    document_path: key,
    is_replacement: !!po.proforma_invoice_url,
    status: "proforma_uploaded",
  };
  await audit(db, user, po.proforma_invoice_url ? "PROFORMA_REPLACED" : "PROFORMA_UPLOADED", id, {
    ...result,
    previous_document: po.proforma_invoice_url,
    request_id: po.purchase_request_id,
  });
  await notifyPurchase(db, po, "proforma_invoice", ["accounts", "manager"]);
  return result;
}

export async function payment(db, user, input, action) {
  const approving = action === "approve_payment" || action === "reject_payment";
  const branch = branchFor(user, approving ? ["manager"] : finance, input.p_branch_id);
  const po = await lockOrder(db, branch, input.p_po_id);
  requireValue(
    po.proforma_invoice_url && ["proforma_uploaded", "confirmed"].includes(po.status),
    "An open order with a proforma is required",
  );
  const total = cents(po.total_amount),
    paid = cents(po.payment_amount ?? 0, true);
  const result = {
    success: true,
    po_id: po.id,
    paid_amount: paid / 100,
    outstanding_balance: (total - paid) / 100,
  };
  if (action === "submit_payment_request") {
    requireValue(
      ["pending", "rejected"].includes(po.payment_status) && paid < total,
      "Payment is not eligible for submission",
    );
    await db.execute(
      "UPDATE purchase_orders SET payment_status='submitted',payment_submitted_by=?,payment_submitted_at=UTC_TIMESTAMP(6),payment_rejection_reason=NULL,payment_approved_by=NULL,payment_approved_at=NULL,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [user.id, po.id],
    );
    result.payment_status = "submitted";
  } else if (approving) {
    requireValue(po.payment_status === "submitted", "Payment must be submitted first");
    const approved = action === "reject_payment" ? false : input.p_approve;
    requireValue(typeof approved === "boolean", "Choose approve or reject");
    result.payment_status = approved ? "approved" : "rejected";
    await db.execute(
      "UPDATE purchase_orders SET payment_status=?,payment_approved_by=?,payment_approved_at=UTC_TIMESTAMP(6),payment_rejection_reason=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [result.payment_status, user.id, approved ? null : text(input.p_notes), po.id],
    );
  } else {
    const amount = cents(input.p_payment_amount),
      day = date(input.p_payment_date),
      method = input.p_payment_method;
    requireValue(
      ["bank_transfer", "cheque", "cash", "upi", "rtgs", "neft", "other"].includes(method),
      "Invalid payment method",
    );
    const reference = text(input.p_payment_reference, 120)?.toLowerCase() ?? null;
    const key = input.p_idempotency_key ?? (reference ? "ref:" + reference : null);
    requireValue(
      key && typeof key === "string" && key.length <= 128,
      "Provide a payment reference or an idempotency key",
    );
    const [[prior]] = await db.execute(
      "SELECT id FROM purchase_payments WHERE purchase_order_id=? AND (operation_key=? OR payment_reference=?) LIMIT 1",
      [po.id, key, reference],
    );
    requireValue(!prior, "This payment is already recorded");
    requireValue(po.payment_status === "approved", "Payment must be approved");
    requireValue(amount <= total - paid, "Payment exceeds the outstanding balance");
    const id = randomUUID(),
      next = paid + amount;
    await db.execute(
      "INSERT INTO purchase_payments (id,branch_id,purchase_order_id,amount,payment_date,payment_method,payment_reference,operation_key,notes,recorded_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [
        id,
        branch,
        po.id,
        money(amount),
        day,
        method,
        reference,
        key,
        text(input.p_payment_notes),
        user.id,
      ],
    );
    result.payment_id = id;
    result.payment_status = next === total ? "completed" : "approved";
    result.paid_amount = next / 100;
    result.outstanding_balance = (total - next) / 100;
    await db.execute(
      `UPDATE purchase_orders SET payment_amount=?,payment_status=?,payment_date=?,payment_method=?,payment_reference=?,payment_notes=?,
      payment_recorded_by=?,payment_recorded_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6) WHERE id=?`,
      [
        money(next),
        result.payment_status,
        day,
        method,
        reference,
        text(input.p_payment_notes),
        user.id,
        po.id,
      ],
    );
  }
  await audit(
    db,
    user,
    action === "record_payment"
      ? "PAYMENT_RECORDED"
      : "PAYMENT_" + result.payment_status.toUpperCase(),
    result.payment_id ?? po.id,
    { ...result, request_id: po.purchase_request_id, notes: text(input.p_notes) },
  );
  if (action === "submit_payment_request")
    await notifyPurchase(db, po, "payment_approval", ["manager"]);
  if (approving) await notifyPurchase(db, po, "payment_" + result.payment_status, ["accounts"]);
  if (result.payment_status === "completed")
    await notifyPurchase(db, po, "payment_completed", ["purchase", "manager"]);
  return result;
}

async function uniqueInvoice(db, po, number, exclude = null) {
  await db.execute("SELECT id FROM suppliers WHERE id=? FOR UPDATE", [po.supplier_id]);
  const [[duplicate]] = await db.execute(
    "SELECT id FROM purchase_bills WHERE supplier_id=? AND LOWER(TRIM(supplier_invoice_number))=LOWER(?) AND voided_at IS NULL AND (? IS NULL OR id<>?) LIMIT 1",
    [po.supplier_id, number, exclude, exclude],
  );
  requireValue(!duplicate, "This supplier invoice number has already been used");
}
export async function registerBill(db, user, input, mode) {
  const accounting = mode === "accounts";
  const branch = branchFor(
    user,
    accounting ? ["accounts"] : mode ? buyers : [...buyers, "accounts"],
    input.p_branch_id,
  );
  const po = await lockOrder(db, branch, accounting ? input.p_purchase_order_id : input.p_po_id);
  const multi = !po.raw_material_id;
  requireValue(accounting || mode === multi, "Use the matching purchase order bill workflow");
  requireValue(
    po.status !== "cancelled" &&
      (accounting || (po.status !== "fully_received" && !po.stock_posted_at)),
    "Order closed for new bills",
  );
  const number = text(
    accounting ? input.p_supplier_invoice_number : input.p_supplier_bill_number,
    120,
  );
  const day = date(accounting ? input.p_supplier_invoice_date : input.p_bill_date);
  const amount = cents(accounting ? input.p_invoice_amount : input.p_bill_amount);
  const tax = accounting ? cents(input.p_tax_percent ?? 0, true) : 0;
  const total = Math.round(amount * (1 + tax / 10000));
  requireValue(
    tax <= 10000 && total < 1e14 && (!accounting || cents(input.p_total_amount) === total),
    "Invoice amount mismatch",
  );
  requireValue(number, "Supplier bill number required");
  if (po.proforma_invoice_url) {
    requireValue(total === cents(po.total_amount), "Bill total differs from the proforma");
    const [[previous]] = await db.execute(
      "SELECT id FROM purchase_bills WHERE purchase_order_id=? AND voided_at IS NULL LIMIT 1",
      [po.id],
    );
    requireValue(!previous, "The proforma already has a supplier bill");
  }
  requireValue(
    !input.p_supplier_id || input.p_supplier_id === po.supplier_id,
    "Bill supplier differs from the order",
  );
  await uniqueInvoice(db, po, number);
  const [[existing]] = await db.execute(
    "SELECT id FROM purchase_bills WHERE purchase_order_id=? AND voided_at IS NULL LIMIT 1",
    [po.id],
  );
  requireValue(!existing || !multi, "This order already has a bill");
  let receipt = null;
  const receiptId = accounting ? input.p_goods_receipt_id : input.p_receipt_id;
  if (receiptId) {
    const [[row]] = await db.execute(
      "SELECT * FROM raw_material_receipts WHERE id=? AND branch_id=? AND purchase_order_id=? AND status=? FOR UPDATE",
      [receiptId, branch, po.id, accounting ? "confirmed" : "draft"],
    );
    requireValue(row && (accounting || !row.purchase_bill_id), "Receipt unavailable for this bill");
    receipt = row;
  }
  const path = await storeDocument(
    db,
    po,
    accounting
      ? { ...input, p_document_path: input.p_invoice_document_url ?? input.p_document_path }
      : input,
  );
  const id = randomUUID(),
    billNumber = await allocateNumber(db, "PB");
  const [lines] = await db.execute(
    "SELECT quantity FROM purchase_order_items WHERE purchase_order_id=?",
    [po.id],
  );
  requireValue(!multi || lines.length > 0, "Order has no materials");
  const qty =
    accounting && input.p_invoiced_qty != null
      ? quantity(input.p_invoiced_qty)
      : (receipt?.quantity_received ?? (lines.length === 1 ? lines[0].quantity : null));
  const mismatch = !!receipt && qty !== receipt.quantity_received;
  await db.execute(
    `INSERT INTO purchase_bills (id,bill_number,branch_id,purchase_order_id,supplier_id,raw_material_id,goods_receipt_id,supplier_invoice_number,supplier_invoice_date,
    invoice_amount,tax_percent,total_amount,invoice_document_url,notes,status,created_by,invoiced_qty,quantity_mismatch,due_date,payment_reference,payment_notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?,?)`,
    [
      id,
      billNumber,
      branch,
      po.id,
      po.supplier_id,
      po.raw_material_id,
      receipt?.id ?? null,
      number,
      day,
      money(amount),
      money(tax),
      money(total),
      path,
      text(accounting ? input.p_notes : input.p_remarks),
      user.id,
      qty,
      mismatch,
      accounting && input.p_due_date ? date(input.p_due_date) : null,
      accounting ? text(input.p_payment_reference) : null,
      accounting ? text(input.p_payment_notes) : null,
    ],
  );
  if (receipt && !accounting)
    await db.execute("UPDATE raw_material_receipts SET purchase_bill_id=? WHERE id=?", [
      id,
      receipt.id,
    ]);
  if (multi && !po.proforma_invoice_url)
    await db.execute(
      "UPDATE purchase_orders SET total_amount=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [money(total), po.id],
    );
  const result = {
    success: true,
    po_id: po.id,
    bill_id: id,
    bill_number: billNumber,
    supplier_bill_number: number,
    bill_amount: total / 100,
    bill_date: day,
    document_path: path,
    status: "draft",
    quantity_mismatch: mismatch,
  };
  await audit(db, user, "PURCHASE_BILL_RECORDED", id, {
    ...result,
    request_id: po.purchase_request_id,
    receipt_id: receipt?.id,
  });
  await notifyPurchase(db, po, "purchase_bill", ["accounts"]);
  return result;
}
export async function changeBill(db, user, input, action) {
  const branch = branchFor(
    user,
    action === "void_cancelled_purchase_bill" ? buyers : ["accounts"],
    input.p_branch_id,
  );
  const voiding = action === "void_cancelled_purchase_bill";
  let poId = input.p_po_id;
  if (!voiding) {
    const [[record]] = await db.execute(
      "SELECT purchase_order_id FROM purchase_bills WHERE id=? AND branch_id=?",
      [input.p_bill_id, branch],
    );
    check(record, "Bill unavailable");
    poId = record.purchase_order_id;
  }
  const po = await lockOrder(db, branch, poId);
  const [[bill]] = await db.execute(
    "SELECT * FROM purchase_bills WHERE purchase_order_id=? AND branch_id=? AND (? IS NULL OR id=?) AND voided_at IS NULL FOR UPDATE",
    [po.id, branch, input.p_bill_id ?? null, input.p_bill_id ?? null],
  );
  requireValue(
    bill && bill.status === "draft" && (!voiding || !bill.payment_reference),
    "Only eligible draft bills can be changed",
  );
  if (voiding) {
    const [[received]] = await db.execute(
      "SELECT 1 FROM raw_material_receipts WHERE purchase_order_id=? AND status='confirmed' LIMIT 1",
      [po.id],
    );
    requireValue(
      po.status === "cancelled" &&
        !po.raw_material_id &&
        !received &&
        !po.stock_posted_at &&
        !po.received_qty &&
        !Number(po.payment_amount),
      "Only cancelled item orders without receipts can be voided",
    );
    await db.execute(
      "UPDATE purchase_bills SET voided_at=UTC_TIMESTAMP(6),voided_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [user.id, bill.id],
    );
  } else if (action === "finalize_purchase_bill") {
    requireValue(po.status !== "cancelled", "Cancelled order");
    await db.execute(
      "UPDATE purchase_bills SET status='finalized',finalized_at=UTC_TIMESTAMP(6),finalized_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [user.id, bill.id],
    );
  } else {
    requireValue(
      po.status !== "cancelled" &&
        !po.received_qty &&
        !po.stock_posted_at &&
        !Number(po.payment_amount) &&
        !["partially_received", "fully_received"].includes(po.status),
      "Posted or paid bills cannot be edited",
    );
    const number = text(input.p_supplier_invoice_number ?? bill.supplier_invoice_number, 120);
    requireValue(number, "Supplier invoice number required");
    await uniqueInvoice(db, po, number, bill.id);
    const amount = cents(input.p_invoice_amount ?? bill.invoice_amount),
      tax = cents(input.p_tax_percent ?? bill.tax_percent, true);
    requireValue(tax <= 10000, "Invalid tax");
    const total = Math.round(amount * (1 + tax / 10000));
    requireValue(
      (input.p_total_amount == null || cents(input.p_total_amount) === total) &&
        (!po.proforma_invoice_url || total === cents(po.total_amount)),
      "Invoice amount mismatch",
    );
    const path =
      input.p_content_base64 != null || input.p_invoice_document_url != null
        ? await storeDocument(db, po, { ...input, p_document_path: input.p_invoice_document_url })
        : bill.invoice_document_url;
    const qty = input.p_invoiced_qty == null ? bill.invoiced_qty : quantity(input.p_invoiced_qty);
    const [[receipt]] = await db.execute(
      "SELECT quantity_received FROM raw_material_receipts WHERE id=? AND purchase_order_id=? AND branch_id=?",
      [bill.goods_receipt_id, po.id, branch],
    );
    const mismatch = !!receipt && qty != null && qty !== receipt.quantity_received;
    await db.execute(
      `UPDATE purchase_bills SET supplier_invoice_number=?,supplier_invoice_date=?,invoice_amount=?,tax_percent=?,total_amount=?,
      invoice_document_url=?,invoiced_qty=?,quantity_mismatch=?,due_date=?,payment_reference=?,payment_notes=?,notes=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?`,
      [
        number,
        date(input.p_supplier_invoice_date ?? bill.supplier_invoice_date),
        money(amount),
        money(tax),
        money(total),
        path,
        qty,
        mismatch,
        input.p_due_date ? date(input.p_due_date) : bill.due_date,
        text(input.p_payment_reference ?? bill.payment_reference),
        text(input.p_payment_notes ?? bill.payment_notes),
        text(input.p_notes ?? bill.notes),
        bill.id,
      ],
    );
    if (!po.raw_material_id)
      await db.execute(
        "UPDATE purchase_orders SET total_amount=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
        [money(total), po.id],
      );
  }
  const result = {
    success: true,
    bill_id: bill.id,
    po_id: po.id,
    status: voiding ? "voided" : action === "finalize_purchase_bill" ? "finalized" : "draft",
  };
  await audit(
    db,
    user,
    voiding
      ? "PURCHASE_BILL_VOIDED"
      : action === "finalize_purchase_bill"
        ? "PURCHASE_BILL_FINALIZED"
        : "PURCHASE_BILL_EDITED",
    bill.id,
    {
      ...result,
      request_id: po.purchase_request_id,
      previous_document: bill.invoice_document_url,
      previous_amount: bill.total_amount,
    },
  );
  if (action === "finalize_purchase_bill")
    await notifyPurchase(db, po, "purchase_bill_finalized", ["purchase", "manager"]);
  return result;
}

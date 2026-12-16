/** Coordinación recuperable de tareas fiscales de Mostrador. Sin dependencias de Deno ni ARCA. */
export interface FiscalTaskClaim {
  id: string;
  company_id: string;
  claim_token: string;
}

export interface FiscalDocument {
  invoice_id?: string;
  status: string;
  message?: string;
}

export interface FiscalAuthorization {
  id: string;
  status: string;
  message: string | null;
}

export interface FiscalWorkerDependencies {
  claim(limit: number): Promise<FiscalTaskClaim[]>;
  ensure(task: FiscalTaskClaim): Promise<FiscalDocument>;
  authorize(companyId: string, invoiceId: string): Promise<FiscalAuthorization | undefined>;
  finish(task: FiscalTaskClaim, status: "factura_pendiente" | "autorizada" | "rechazada", error: string | null): Promise<void>;
}

export async function processPosFiscalTasks(deps: FiscalWorkerDependencies) {
  const results: Array<{ taskId: string; status: string; message?: string }> = [];
  // Tomar cada tarea justo antes de procesarla: el lease no envejece mientras
  // ARCA tarda en responder por las tareas anteriores del mismo lote.
  for (let index = 0; index < 3; index++) {
    const [task] = await deps.claim(1);
    if (!task) break;
    let status: "factura_pendiente" | "autorizada" | "rechazada" = "factura_pendiente";
    let message: string | null = null;
    try {
      const document = await deps.ensure(task);
      if (document.status === "rechazada") {
        // La RPC ya guardó el rechazo. Requiere una corrección explícita.
        results.push({ taskId: task.id, status: "rechazada", ...(document.message ? { message: document.message } : {}) });
        continue;
      }
      if (!document.invoice_id) throw new Error("La tarea no devolvió una factura.");
      if (document.status === "autorizada") {
        status = "autorizada";
      } else {
        const outcome = await deps.authorize(task.company_id, document.invoice_id);
        status = outcome?.status === "autorizada" ? "autorizada" : outcome?.status === "rechazada" ? "rechazada" : "factura_pendiente";
        message = outcome?.message ?? null;
      }
    } catch (err) {
      message = err instanceof Error ? err.message : "No se pudo procesar la factura.";
    }
    try {
      await deps.finish(task, status, message);
      results.push({ taskId: task.id, status, ...(message ? { message } : {}) });
    } catch (err) {
      // Un lease cedido o una caída de DB queda recuperable; seguir con el lote.
      results.push({ taskId: task.id, status: "procesando", message: err instanceof Error ? err.message : "No se pudo guardar el estado." });
    }
  }
  return { results };
}

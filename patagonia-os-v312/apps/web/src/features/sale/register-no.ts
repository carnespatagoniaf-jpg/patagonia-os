// Varias cajas por sucursal (migración 253, Sistema Supermercado): el número de caja de esta PC, por sucursal, guardado
// en el navegador. Sin dato: la caja 1.

const key = (branchId: string) => `patagonia-register-no-${branchId}`;

export function readRegisterNo(branchId: string): number {
  try {
    const n = Number(localStorage.getItem(key(branchId)));
    return Number.isInteger(n) && n >= 1 && n <= 99 ? n : 1;
  } catch {
    return 1;
  }
}

export function saveRegisterNo(branchId: string, n: number) {
  try {
    localStorage.setItem(key(branchId), String(n));
  } catch {
    // sin almacenamiento: queda en la caja 1
  }
}

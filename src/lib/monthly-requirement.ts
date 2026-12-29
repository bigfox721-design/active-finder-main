export function monthlyRequirement(
  demand: number,
  stock: number,
  entries: readonly { entry_date: string; completed_qty: number | null }[],
  start: string,
  end: string,
) {
  // The carry-forward query also returns days before this planning month.
  const completed = entries.reduce(
    (total, entry) =>
      entry.entry_date >= start && entry.entry_date <= end
        ? total + (entry.completed_qty ?? 0)
        : total,
    0,
  );
  // Stock includes unsold production. Only credit units beyond recorded output
  // separately when there is no batch allocation identifying opening stock.
  const extraStock = Math.max(0, stock - completed);
  const planTarget = Math.max(0, demand - extraStock);
  return {
    completed,
    extraStock,
    planTarget,
    productionRequired: Math.max(0, planTarget - completed),
  };
}

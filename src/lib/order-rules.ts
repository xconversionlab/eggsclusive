export function dairyOrderError(eggs: number, water: number, dairyPaise: number): string | null {
  return eggs === 0 && water === 0 && dairyPaise > 0 && dairyPaise < 99900
    ? "Milk and curd require eggs or water, or a minimum dairy-only subtotal of ₹999." : null;
}

export function isFullyPaidLink(link: { reference_id?: string; currency?: string; amount?: number; amount_paid?: number; status?: string }, order: {id:string;total_paise:number}): boolean {
  return link.reference_id === order.id && link.currency === "INR" &&
    Number(link.amount) === Number(order.total_paise) && Number(link.amount_paid) === Number(order.total_paise) &&
    link.status === "paid";
}

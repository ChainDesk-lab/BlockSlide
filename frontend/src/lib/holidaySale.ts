/**
 * Holiday Sale: 50% off the Shop until 2 Jan 2027. Off unless a build sets NEXT_PUBLIC_HOLIDAY_SALE=true.
 * The banner describes prices the chain already charges, so turn the flag on only after the sale Safe
 * batch has executed, and turn it off (with the restore batch) when the sale ends.
 */
export const HOLIDAY_SALE_ENABLED = process.env.NEXT_PUBLIC_HOLIDAY_SALE === "true";

export const HOLIDAY_SALE_TITLE = "Holiday Sale, 50% off until 2 Jan";
export const HOLIDAY_SALE_NOTE = "Every price in the Shop is half price until 2 Jan. The prices shown are the sale prices.";

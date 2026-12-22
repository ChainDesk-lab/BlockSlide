# Holiday Sale: Safe batches

Two Safe Transaction Builder files for the Game2048 proxy (0xD551…8ceB6), owner Safe 0x53C1…C773 (2 of 3).

- `holiday-sale-50-off.json`: sale prices, to execute now. Six calls: setShopPrices(250, 750, 2000, 50) and setCosmeticPrice for items 1 to 5 at 75, 60, 50, 35, 25 G$.
- `restore-shop-prices-2-jan.json`: restores the pre-sale prices on 2 Jan. setShopPrices(500, 1500, 4000, 100) and cosmetics at 150, 125, 100, 75, 50 G$.

Both are local JSON. Nothing is signed or sent by generating them. Execute the sale batch before setting NEXT_PUBLIC_HOLIDAY_SALE=true on the site, and turn the flag off when restoring.

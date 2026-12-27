// Layout dimensions are native-independent logical pixels. The rail and cart
// are reserved before choosing columns so a split screen never uses a full-width grid.
export function posLayout(width: number, height: number) {
  const split = width >= 1100 && height >= 600;
  const railWidth = split ? 112 : 0;
  const cartWidth = split ? Math.min(420, Math.max(360, Math.round(width * 0.30))) : 0;
  const gutter = width < 480 ? 12 : 20;
  const catalogWidth = width - railWidth - cartWidth - gutter * (split ? 3 : 2);
  const columns = Math.max(2, Math.min(5, Math.floor(catalogWidth / 170)));

  return { split, railWidth, cartWidth, gutter, columns };
}

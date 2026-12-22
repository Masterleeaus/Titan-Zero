const pageSize = 30;
const maxOffset = 10000;
const lastPageOffset = Math.floor(maxOffset / pageSize) * pageSize;

export function pageNavigation(offset: number, hasMore: boolean) {
  const limited = hasMore && offset >= lastPageOffset;
  return {
    previous: offset === 0 ? null : Math.max(0, offset - pageSize),
    next: hasMore && !limited ? offset + pageSize : null,
    limited,
  };
}

/** PostgREST's `max_rows` (supabase/config.toml): a page, and the size a short page is measured by. */
const PAGE = 1000;

type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Every row of an ordered read, page by page, until a page comes back short. */
export async function readAll<T>(what: string, page: (from: number, to: number) => PageResult<T>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    const window = data ?? [];
    rows.push(...window);
    if (window.length < PAGE) return rows;
  }
}

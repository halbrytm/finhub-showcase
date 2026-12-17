-- Step 2.2 of .ai/specs/2026-09-29-job1-close-the-month.md: the colour group of
-- a category (§6.4; D29, D30) and the backfill that gives every existing
-- category its group.
--
-- THE COLUMN. `categories.color_group` holds a slug, never a Polish name: the
-- 13 slugs are also the design tokens' keys (`clA-grp-{slug}-tint|dot|ink`), so
-- a colour is changed in the tokens with no migration, and the database knows
-- only which group a category belongs to. Ten are the expense parents of
-- `Analiza kosztów`; the other three are `przychody`, `oszczednosci` and
-- `neutral`. The default keeps every existing writer working —
-- `scripts/import-history/` inserts categories without this column and lands on
-- `neutral` — and job 4's "Dodaj kategorię" sets the group explicitly.
--
-- Table-level privileges are unchanged: the initial schema's grants on
-- `public.categories` are table-wide, so they already cover a new column.
--
-- THE BACKFILL. The map below is the owner's `Analiza kosztów` tree (2026-09-30,
-- category names only) plus D30 for the categories outside it, as recorded in
-- spec §6.4. A name is matched case-insensitively (see the `where`), and a
-- category the map does not name keeps `neutral`: that is the intended outcome
-- for the retired `Pożyczka`, and the visible sign of a name that did not match
-- for any other. Two names contain a comma and are one category each, as the
-- bank names them: "Multimedia, książki i prasa" and "TV, internet, telefon".
--
-- On an empty database (the local stack, every test run) the update touches no
-- row. On production it touches the imported categories. It inserts nothing,
-- and every name appears in the list once, so no category is updated twice.
--
-- Not watched by the activity log: §6.3 watches `transactions`,
-- `merchant_categories`, `merchant_settings` and (from step 4.3) `closed_months`,
-- and there is no trigger on `categories`, so this update logs nothing.
--
-- The whole Nieistotne group is grey (owner, 2026-09-30), but that is a colour
-- choice and lives in the tokens: `nieistotne` stays its own group here.

alter table public.categories
  add column color_group text not null default 'neutral',
  add constraint categories_color_group_check
    check (color_group in (
      'codzienne', 'dom', 'auto', 'dzieci', 'osobiste', 'rozrywka', 'platnosci',
      'nieistotne', 'firmowe', 'nieskat', 'przychody', 'oszczednosci', 'neutral'
    ));

update public.categories as c
   set color_group = m.color_group
  from (values
    -- auto
    ('Paliwo', 'auto'),
    ('Parking i opłaty', 'auto'),
    ('Przejazdy', 'auto'),
    ('Serwis i części', 'auto'),
    ('Ubezpieczenie auta', 'auto'),
    ('Auto i transport - inne', 'auto'),
    -- codzienne (Alkohol is retired, D30, and keeps its group until the owner
    -- deactivates it)
    ('Jedzenie poza domem', 'codzienne'),
    ('Żywność i chemia domowa', 'codzienne'),
    ('Codzienne wydatki - inne', 'codzienne'),
    ('Alkohol', 'codzienne'),
    -- dom
    ('Czynsz i wynajem', 'dom'),
    ('Gaz', 'dom'),
    ('Ogrzewanie', 'dom'),
    ('Prąd', 'dom'),
    ('Woda i kanalizacja', 'dom'),
    ('Akcesoria i wyposażenie', 'dom'),
    ('Remont i ogród', 'dom'),
    ('Ubezpieczenie domu', 'dom'),
    ('Usługi domowe', 'dom'),
    ('Spłaty rat', 'dom'),
    ('Dom - inne', 'dom'),
    -- dzieci
    ('Art. dziecięce i zabawki', 'dzieci'),
    ('Przedszkole i opiekunka', 'dzieci'),
    ('Szkoła i wyprawka', 'dzieci'),
    ('Zajęcia dodatkowe', 'dzieci'),
    ('Dzieci - inne', 'dzieci'),
    ('Dzieci - zdrowie', 'dzieci'),
    -- nieskat (D30: Inne -> Nieskategoryzowane)
    ('Wypłata gotówki', 'nieskat'),
    ('Bez kategorii', 'nieskat'),
    ('Inne', 'nieskat'),
    -- osobiste
    ('Edukacja', 'osobiste'),
    ('Elektronika', 'osobiste'),
    ('Multimedia, książki i prasa', 'osobiste'),
    ('Odzież i obuwie', 'osobiste'),
    ('Prezenty i wsparcie', 'osobiste'),
    ('Zdrowie i uroda', 'osobiste'),
    ('Student Loan', 'osobiste'),
    ('Osobiste - inne', 'osobiste'),
    -- platnosci
    ('Opłaty i odsetki', 'platnosci'),
    ('Podatki', 'platnosci'),
    ('TV, internet, telefon', 'platnosci'),
    ('Ubezpieczenia', 'platnosci'),
    ('Płatności - inne', 'platnosci'),
    -- rozrywka
    ('Podróże i wyjazdy', 'rozrywka'),
    ('Sport i hobby', 'rozrywka'),
    ('Wyjścia i wydarzenia', 'rozrywka'),
    ('Rozrywka - inne', 'rozrywka'),
    -- nieistotne (the sheet spells Przelew własny "własty" in the tree; the
    -- category is stored as "Przelew własny", which the history import
    -- insists on)
    ('Spłata karty kredytowej', 'nieistotne'),
    ('Nieistotne - inne', 'nieistotne'),
    ('Przelew własny', 'nieistotne'),
    -- firmowe (D30: Firmowe - inne -> Zakupy firmowe)
    ('Zakupy firmowe', 'firmowe'),
    ('Firmowe - inne', 'firmowe'),
    -- przychody (D30)
    ('Wynagrodzenie', 'przychody'),
    ('Premia', 'przychody'),
    ('Wpływy - inne', 'przychody'),
    -- oszczednosci (D30)
    ('Regularne oszczędzanie', 'oszczednosci'),
    ('Lokaty i konto oszcz.', 'oszczednosci'),
    ('Oszczędności i inw. - inne', 'oszczednosci')
    -- neutral: Pożyczka (retired) and anything else — the column's default.
  ) as m (name, color_group)
 -- Matched the way the history import folds a name (scripts/import-history/
 -- categories.ts: trim, then lower case), not exactly: the map's spelling comes
 -- from the owner's tree, the stored spelling from whichever variant won the
 -- import's tally, and the two may differ in case. /cto's decision, 2026-09-30.
 -- The import stores no two names that fold alike, so no row matches twice.
 where lower(btrim(c.name)) = lower(m.name);

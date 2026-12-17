/** HM4 #230 AC6: the catalogue must retain the approved properties and discard content. */
import { expect, it } from 'vitest';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
it('#230 keeps both swipe directions and seen undo without transaction identity or text', () => {
  for (const direction of ['left','right']) {
    expect(sanitize('row_swiped',{ direction, screen:'/transakcje', transaction_id:crypto.randomUUID(), title:'Invented private title' }))
      .toEqual({ direction,screen:'/transakcje' });
  }
  expect(sanitize('undo_used',{ action:'seen',seconds_after:3,token:'invented private token' }))
    .toEqual({ action:'seen',seconds_after:3 });
  expect(sanitize('row_swiped',{ direction:'up', screen:'/transakcje' })).toEqual({ screen:'/transakcje' });
});

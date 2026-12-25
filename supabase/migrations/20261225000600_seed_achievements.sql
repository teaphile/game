-- Static achievement catalogue. Awarded by public._award_achievements().
insert into public.achievements (code, name, description, sort_order) values
  ('first_round', 'First Round', 'Completed your first round of LORE CLUB.', 1),
  ('perfect_detective', 'Perfect Detective', 'Identified every author correctly in a single round.', 2),
  ('master_bluffer', 'Master Bluffer', 'Fooled three or more players with one round.', 3),
  ('five_games', 'Five Games Completed', 'Finished five games in your clubs.', 4),
  ('legendary_answer', 'Legendary Answer', 'Wrote an answer that collected three or more votes.', 5),
  ('crowd_favourite', 'Crowd Favourite', 'Won the funniest-answer vote twice in one game.', 6),
  ('consistent_champion', 'Consistent Champion', 'Topped the scoreboard in three completed games.', 7)
on conflict (code) do update set
  name = excluded.name,
  description = excluded.description,
  sort_order = excluded.sort_order;

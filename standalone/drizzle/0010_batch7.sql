-- 0010_batch7.sql — batch 7: interne notitie bij een boeking.
-- Alleen zichtbaar voor de zaak in het dashboard, nooit voor de klant.
-- De notitie staat direct in de tabel (geen extra tabel nodig): de zaak
-- schrijft er hooguit één per boeking en bewerkt of verwijdert die.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS internal_note TEXT NOT NULL DEFAULT '';

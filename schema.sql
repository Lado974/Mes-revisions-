-- Table des matières
create table if not exists public.subjects (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  color text default 'green' check (color in ('green', 'blue')),
  exam_date date,
  created_at timestamptz default now()
);

-- Table des chapitres / cours
create table if not exists public.chapters (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  subject_id uuid references public.subjects(id) on delete cascade not null,
  title text not null,
  content text default '',
  status text default 'todo' check (status in ('todo', 'in_progress', 'reviewed')),
  best_score integer default 0 check (best_score >= 0 and best_score <= 100),
  updated_at timestamptz default now()
);

-- Table des points faibles détectés lors des exercices
create table if not exists public.weak_points (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  subject_id uuid references public.subjects(id) on delete cascade,
  chapter_id uuid references public.chapters(id) on delete cascade,
  question text not null,
  expected_answer text not null,
  note text default '',
  mastered boolean default false,
  created_at timestamptz default now()
);

-- Sécurité : chaque utilisateur n'accède qu'à ses propres données
alter table public.subjects enable row level security;
alter table public.chapters enable row level security;
alter table public.weak_points enable row level security;

create policy "Acces personnel matieres" on public.subjects
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "Acces personnel chapitres" on public.chapters
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "Acces personnel points faibles" on public.weak_points
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
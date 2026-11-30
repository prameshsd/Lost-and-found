-- ============================================================
-- LOST & FOUND HUB — database setup (run ONCE in Supabase SQL Editor)
-- ============================================================

-- 1. TABLES -------------------------------------------------
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'user' check (role in ('user','admin')),
  created_at timestamptz not null default now()
);

create table items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null check (type in ('lost','found')),
  title text not null,
  category text not null,
  zone text not null,
  event_date date not null default current_date,
  description text,
  image_url text,
  blur_image boolean not null default false,
  status text not null default 'open' check (status in ('open','claim_pending','returned')),
  created_at timestamptz not null default now()
);

-- private verification details (never public)
create table item_secrets (
  item_id uuid primary key references items(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  verification_question text not null,
  verification_answer text not null,
  contact text
);

create table claims (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  claimant_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  answer text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  unique (item_id, claimant_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references claims(id) on delete cascade,
  sender_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

-- 2. HELPER FUNCTIONS & TRIGGERS ----------------------------
create function is_admin() returns boolean
language sql security definer set search_path = public stable as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin');
$$;

create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''));
  return new;
end $$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function handle_new_user();

-- when someone submits a claim, item becomes "claim_pending"
create function on_claim_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update items set status = 'claim_pending' where id = new.item_id and status = 'open';
  return new;
end $$;

create trigger claim_created after insert on claims
for each row execute function on_claim_created();

-- if the last open claim is rejected, item goes back to "open"
create function on_claim_updated() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'rejected' and not exists (
    select 1 from claims where item_id = new.item_id and status in ('pending','approved')
  ) then
    update items set status = 'open' where id = new.item_id and status = 'claim_pending';
  end if;
  return new;
end $$;

create trigger claim_updated after update on claims
for each row execute function on_claim_updated();

-- claimants can read the QUESTION (never the answer)
create function get_question(p_item uuid) returns text
language sql security definer set search_path = public stable as $$
  select verification_question from item_secrets
  where item_id = p_item and auth.uid() is not null;
$$;

-- contact details are revealed only to the poster or an approved claimant
create function get_contact(p_item uuid) returns text
language sql security definer set search_path = public stable as $$
  select s.contact from item_secrets s join items i on i.id = s.item_id
  where s.item_id = p_item and (
    i.user_id = auth.uid() or exists (
      select 1 from claims c
      where c.item_id = p_item and c.claimant_id = auth.uid() and c.status = 'approved'
    )
  );
$$;

-- 3. ROW LEVEL SECURITY (who can see / change what) ---------
alter table profiles     enable row level security;
alter table items        enable row level security;
alter table item_secrets enable row level security;
alter table claims       enable row level security;
alter table messages     enable row level security;

create policy "read own profile" on profiles for select to authenticated
  using (id = auth.uid());

create policy "anyone can browse items" on items for select using (true);
create policy "post own items" on items for insert to authenticated
  with check (user_id = auth.uid());
create policy "update own items or admin" on items for update to authenticated
  using (user_id = auth.uid() or is_admin())
  with check (user_id = auth.uid() or is_admin());
create policy "delete own items or admin" on items for delete to authenticated
  using (user_id = auth.uid() or is_admin());

create policy "read own secrets" on item_secrets for select to authenticated
  using (user_id = auth.uid() or is_admin());
create policy "add own secrets" on item_secrets for insert to authenticated
  with check (user_id = auth.uid()
    and exists (select 1 from items i where i.id = item_id and i.user_id = auth.uid()));

create policy "read related claims" on claims for select to authenticated
  using (claimant_id = auth.uid() or is_admin()
    or exists (select 1 from items i where i.id = claims.item_id and i.user_id = auth.uid()));
create policy "submit claim on others items" on claims for insert to authenticated
  with check (claimant_id = auth.uid()
    and exists (select 1 from items i
      where i.id = item_id and i.user_id <> auth.uid() and i.status <> 'returned'));
create policy "poster decides claim" on claims for update to authenticated
  using (exists (select 1 from items i where i.id = claims.item_id and i.user_id = auth.uid()));
revoke update on claims from anon, authenticated;
grant update (status) on claims to authenticated;

create policy "read chat" on messages for select to authenticated
  using (exists (
    select 1 from claims c join items i on i.id = c.item_id
    where c.id = messages.claim_id and c.status = 'approved'
      and (c.claimant_id = auth.uid() or i.user_id = auth.uid())));
create policy "send chat" on messages for insert to authenticated
  with check (sender_id = auth.uid() and exists (
    select 1 from claims c join items i on i.id = c.item_id
    where c.id = claim_id and c.status = 'approved'
      and (c.claimant_id = auth.uid() or i.user_id = auth.uid())));

-- 4. PHOTO STORAGE ------------------------------------------
insert into storage.buckets (id, name, public) values ('item-images', 'item-images', true);
create policy "photos are public" on storage.objects for select
  using (bucket_id = 'item-images');
create policy "logged in users upload photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-images');

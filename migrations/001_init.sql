create table users (
  id bigint generated always as identity primary key,
  email text not null unique,
  name text not null,
  password_hash text not null,
  verified_at timestamptz,
  is_operator boolean not null default false,
  blocked_at timestamptz,
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id bigint not null references users on delete cascade,
  expires_at timestamptz not null
);
create index sessions_user on sessions (user_id);

create table account_tokens (
  token_hash text primary key,
  user_id bigint not null references users on delete cascade,
  kind text not null check (kind in ('verify', 'reset')),
  expires_at timestamptz not null
);
create index account_tokens_user on account_tokens (user_id);

create table events (
  id bigint generated always as identity primary key,
  user_id bigint not null references users on delete cascade,
  client_key text,
  slug text not null unique,
  title text not null,
  description text not null default '',
  venue text not null default '',
  starts_at timestamptz not null,
  closes_at timestamptz,
  payee_name text not null default '',
  upi_id text not null default '',
  upi_is_business boolean not null default false,
  upi_changed_at timestamptz,
  earlier_upi jsonb not null default '[]',
  contact text not null default '',
  questions jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'live', 'closed')),
  blocked_at timestamptz,
  gate_token text not null unique,
  pass_at timestamptz,
  poster bytea,
  poster_type text,
  poster_tag text,
  created_at timestamptz not null default now(),
  unique (user_id, client_key)
);

create table tickets (
  id bigint generated always as identity primary key,
  event_id bigint not null references events on delete cascade,
  name text not null,
  price_paise int not null check (price_paise >= 0),
  seats int check (seats > 0),
  position int not null,
  archived boolean not null default false
);
create index tickets_event on tickets (event_id);

create table registrations (
  id bigint generated always as identity primary key,
  event_id bigint not null references events on delete cascade,
  ticket_id bigint not null references tickets,
  client_key text not null,
  code text not null unique,
  token text not null unique,
  gate_code text not null unique,
  name text not null,
  email text not null,
  phone text not null,
  quantity int not null default 1 check (quantity between 1 and 20),
  amount_paise int not null check (amount_paise >= 0),
  answers jsonb not null default '{}',
  payer_name text not null default '',
  state text not null default 'unpaid' check (state in ('unpaid', 'checking', 'confirmed', 'problem', 'cancelled')),
  problem text check (problem in ('missing', 'short', 'reused', 'noref')),
  problem_at timestamptz,
  late boolean not null default false,
  claimed_at timestamptz,
  confirmed_at timestamptz,
  confirmed_how text check (confirmed_how in ('statement', 'manual', 'free')),
  confirmed_refs text[] not null default '{}',
  paid_paise int,
  paid_on date,
  entered int not null default 0,
  entered_at timestamptz,
  entry_key text,
  created_at timestamptz not null default now(),
  unique (event_id, client_key),
  check (entered between 0 and quantity)
);
create index registrations_event on registrations (event_id, id);
create index registrations_ticket on registrations (ticket_id);

create table payments (
  registration_id bigint not null references registrations on delete cascade,
  ref text not null check (ref ~ '^[0-9]{12}$'),
  created_at timestamptz not null default now(),
  primary key (registration_id, ref)
);

create table checks (
  id bigint generated always as identity primary key,
  event_id bigint not null references events on delete cascade,
  covered_to date,
  payments_read int not null,
  summary jsonb not null,
  created_at timestamptz not null default now()
);
create index checks_event on checks (event_id, id desc);

create table activity (
  id bigint generated always as identity primary key,
  event_id bigint not null references events on delete cascade,
  registration_id bigint references registrations on delete cascade,
  kind text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index activity_registration on activity (registration_id, id);
create index activity_event on activity (event_id, id);

create table purchases (
  id bigint generated always as identity primary key,
  user_id bigint references users on delete set null,
  event_id bigint references events on delete set null,
  event_title text not null,
  ref text not null unique check (ref ~ '^[0-9]{12}$'),
  payer_name text not null default '',
  amount_paise int not null,
  state text not null default 'claimed' check (state in ('claimed', 'verified', 'rejected')),
  created_at timestamptz not null default now()
);

create table reports (
  id bigint generated always as identity primary key,
  event_id bigint references events on delete set null,
  event_title text not null,
  organiser text not null,
  organiser_email text not null,
  reason text not null,
  contact text not null default '',
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table emails (
  id bigint generated always as identity primary key,
  kind text not null default 'account' check (kind in ('account', 'links', 'ticket', 'problem')),
  registration_id bigint references registrations on delete cascade,
  organiser_id bigint references users on delete cascade,
  recipient text not null,
  reply_to text not null default '',
  subject text not null,
  body_text text not null,
  body_html text not null,
  qr text,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index emails_queue on emails (next_attempt_at) where status = 'queued';
create index emails_sent on emails (sent_at) where status = 'sent';
create index emails_registration on emails (registration_id, id);
create index emails_organiser on emails (organiser_id, created_at);
create index emails_recipient on emails (recipient, created_at);

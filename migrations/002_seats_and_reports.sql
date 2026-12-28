alter table registrations add column number_removed_at timestamptz;
alter table reports add column upi_ids text not null default '';

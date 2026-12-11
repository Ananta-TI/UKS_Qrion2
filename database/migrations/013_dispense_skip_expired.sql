-- ============================================================
-- 013 — Jangan pernah memberikan stok obat yang sudah kedaluwarsa
--
-- dispense_medicines() versi ini:
--   1) membatasi jumlah yang diberikan ke sisa batch yang BELUM lewat
--      (expiry_date null atau > current_date), sehingga stok
--      kedaluwarsa tidak ikut terpakai;
--   2) memotong batch secara FIFO hanya dari batch yang belum lewat;
--   3) mendukung pilihan batch dari form kunjungan lewat "batch_id"
--      pada tiap item. Bila diisi, stok hanya diambil dari batch itu
--      dan tidak pernah melewati tanggal kedaluwarsanya.
--
-- Jalankan di Supabase SQL Editor. Aman dijalankan berulang.
-- ============================================================

create or replace function public.dispense_medicines(
  p_visit_id uuid,
  p_items jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_school uuid := public.current_school_id();
  item jsonb;
  v_med public.medicines%rowtype;
  v_req integer;
  v_take integer;
  v_remaining integer;
  v_deduct integer;
  v_batch_row record;
  v_batch_count integer;
  v_valid_stock integer;
  v_batch_id uuid;
  v_pref_qty integer;
  v_pref_expiry date;
  v_pref_valid boolean;
  dispensed jsonb := '[]'::jsonb;
  skipped jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return jsonb_build_object('dispensed', dispensed, 'skipped', skipped);
  end if;

  for item in select value from jsonb_array_elements(p_items) loop
    v_req := greatest(0, coalesce((item->>'qty')::int, 0));
    if v_req = 0 then
      continue;
    end if;

    select * into v_med from public.medicines where id = (item->>'id')::uuid for update;

    if not found then
      skipped := skipped || jsonb_build_object(
        'id', item->>'id', 'name', coalesce(item->>'name', ''), 'reason', 'not_found');
      continue;
    end if;

    -- Isolasi sekolah: user biasa hanya boleh memotong stok sekolahnya.
    if v_school is not null and v_med.school_id <> v_school then
      skipped := skipped || jsonb_build_object(
        'id', v_med.id, 'name', v_med.name, 'reason', 'forbidden');
      continue;
    end if;

    v_batch_id := nullif(item->>'batch_id', '')::uuid;
    v_pref_valid := false;
    v_take := least(v_req, greatest(0, v_med.stock));

    -- Batasi ke stok yang belum kedaluwarsa bila batch sudah tercatat.
    if to_regclass('public.medicine_batches') is not null then
      if v_batch_id is not null then
        -- Batch dipilih eksplisit dari form kunjungan.
        select qty, expiry_date into v_pref_qty, v_pref_expiry
        from public.medicine_batches
        where id = v_batch_id and medicine_id = v_med.id
        for update;

        if found
           and v_pref_qty > 0
           and (v_pref_expiry is null or v_pref_expiry > current_date) then
          v_pref_valid := true;
          v_take := least(v_take, v_pref_qty);
        else
          -- Batch hilang/kedaluwarsa: jangan pernah memberi stok itu.
          v_take := 0;
        end if;
      else
        select count(*) into v_batch_count
        from public.medicine_batches
        where medicine_id = v_med.id;

        if v_batch_count > 0 then
          select coalesce(sum(qty), 0) into v_valid_stock
          from public.medicine_batches
          where medicine_id = v_med.id
            and qty > 0
            and (expiry_date is null or expiry_date > current_date);

          v_take := least(v_take, greatest(0, v_valid_stock));
        end if;
      end if;
    end if;

    if v_take <= 0 then
      skipped := skipped || jsonb_build_object(
        'id', v_med.id, 'name', v_med.name, 'reason', 'empty');
      continue;
    end if;

    update public.medicines
      set stock = stock - v_take
      where id = v_med.id;

    insert into public.medicine_logs (medicine_id, type, qty, reference_id, notes)
      values (
        v_med.id,
        'out',
        v_take,
        p_visit_id,
        coalesce(p_note, 'Diberikan pada kunjungan')
      );

    -- Kurangi batch: batch pilihan bila ada, selain itu FIFO dan lewati
    -- batch yang sudah kedaluwarsa.
    if to_regclass('public.medicine_batches') is not null then
      if v_pref_valid then
        update public.medicine_batches
          set qty = greatest(0, qty - v_take)
          where id = v_batch_id;
      else
        v_remaining := v_take;
        for v_batch_row in
          select id, qty
          from public.medicine_batches
          where medicine_id = v_med.id
            and qty > 0
            and (expiry_date is null or expiry_date > current_date)
          order by expiry_date nulls last, received_at
        loop
          exit when v_remaining <= 0;
          v_deduct := least(v_batch_row.qty, v_remaining);
          update public.medicine_batches
            set qty = qty - v_deduct
            where id = v_batch_row.id;
          v_remaining := v_remaining - v_deduct;
        end loop;
      end if;
    end if;

    dispensed := dispensed || jsonb_build_object(
      'id', v_med.id,
      'name', v_med.name,
      'qty', v_take,
      'requested', v_req,
      'batch_id', v_batch_id
    );

    if v_take < v_req then
      skipped := skipped || jsonb_build_object(
        'id', v_med.id,
        'name', v_med.name,
        'reason', 'insufficient',
        'requested', v_req,
        'given', v_take
      );
    end if;
  end loop;

  return jsonb_build_object('dispensed', dispensed, 'skipped', skipped);
end;
$$;

grant execute on function public.dispense_medicines(uuid, jsonb, text) to authenticated;

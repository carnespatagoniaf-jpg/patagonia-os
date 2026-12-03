-- 280: el primer conteo del cierre de caja no se puede cambiar. Dueño, 2026-12-03: "en los cierres de caja pueden ir
-- para atrás y emparejar el número, eso está mal, la cajera no puede tener la posibilidad de ir para atrás".
-- Hasta ahora, quien tenía Tesorería (muchas cajeras usan el usuario del dueño) veía la diferencia, tocaba "Volver a
-- contar" y escribía el número que daba justo; y cualquiera podía cancelar, reabrir el cierre y poner otro número.
-- El dueño veía el primer conteo en Control de caja, pero el turno se cerraba con el último.
-- Ahora, en el servidor (no alcanza con esconder el botón):
--   * check_pos_shift_count: si el turno ya tiene un conteo, usa SIEMPRE lo declarado la primera vez, aunque manden
--     otros números (devuelve 'locked' = true para que la pantalla lo avise). Recontrolar con lo mismo sigue andando
--     (después de corregir una venta cobrada con el medio de pago equivocado).
--   * close_pos_shift: si el turno ya tiene un conteo, cierra con el efectivo del primer conteo, no con el que manden.
--     Sin conteo (modo sin servidor, o un cierre viejo) sigue igual.
-- Se inyecta en la definición viva de cada base (staging y prod se separaron otras veces).

do $mig$
declare
  v_proc regprocedure := to_regprocedure('public.check_pos_shift_count(uuid, jsonb, uuid, text)');
  v_def text;
  v_new text;
  v_decl_old text := E'  v_first numeric(14,2);\nbegin\n';
  v_decl_new text := E'  v_first numeric(14,2);\n  v_first_declared jsonb;\n  v_locked boolean := false;\nbegin\n';
  v_check_old text := E'  if p_declared is null or jsonb_typeof(p_declared -> ''cash'') is distinct from ''number'' then\n';
  v_check_new text := E'  -- 280: lo primero que se contó no se cambia.\n'
    || E'  select c.declared into v_first_declared from public.pos_shift_count_checks c\n'
    || E'  where c.pos_shift_id = p_pos_shift_id order by c.attempt limit 1;\n'
    || E'  if v_first_declared is not null then\n'
    || E'    v_locked := v_first_declared is distinct from p_declared;\n'
    || E'    p_declared := v_first_declared;\n'
    || E'  end if;\n\n'
    || E'  if p_declared is null or jsonb_typeof(p_declared -> ''cash'') is distinct from ''number'' then\n';
  v_ret_old text := E'    ''accounts'', v_rows\n  );\nend;';
  v_ret_new text := E'    ''accounts'', v_rows,\n    ''locked'', v_locked\n  );\nend;';
begin
  if v_proc is null then
    raise exception '280: no está check_pos_shift_count';
  end if;
  v_def := replace(pg_get_functiondef(v_proc), E'\r\n', E'\n');
  if position('v_first_declared' in v_def) > 0 then
    raise notice '280: check_pos_shift_count ya estaba';
  else
    if position(v_decl_old in v_def) = 0 or position(v_check_old in v_def) = 0 or position(v_ret_old in v_def) = 0 then
      raise exception '280: check_pos_shift_count no tiene la forma esperada';
    end if;
    v_new := replace(replace(replace(v_def, v_decl_old, v_decl_new), v_check_old, v_check_new), v_ret_old, v_ret_new);
    execute v_new;
  end if;
end
$mig$;

do $mig$
declare
  v_proc regprocedure := to_regprocedure('public.close_pos_shift(uuid, numeric)');
  v_def text;
  v_decl_old text := E'  v_difference_movement uuid;\nbegin\n';
  v_decl_new text := E'  v_difference_movement uuid;\n  v_first_cash numeric(14,2);\nbegin\n';
  v_open_old text := E'  if v_shift.status <> ''open'' then\n    raise exception ''El turno ya está cerrado'';\n  end if;\n';
  v_open_new text := E'  if v_shift.status <> ''open'' then\n    raise exception ''El turno ya está cerrado'';\n  end if;\n\n'
    || E'  -- 280: si la caja ya se contó, se cierra con el efectivo del primer conteo.\n'
    || E'  select (c.declared ->> ''cash'')::numeric into v_first_cash from public.pos_shift_count_checks c\n'
    || E'  where c.pos_shift_id = p_pos_shift_id order by c.attempt limit 1;\n'
    || E'  if v_first_cash is not null then\n'
    || E'    p_closing_counted_cash := v_first_cash;\n'
    || E'  end if;\n';
begin
  if v_proc is null then
    raise exception '280: no está close_pos_shift';
  end if;
  v_def := replace(pg_get_functiondef(v_proc), E'\r\n', E'\n');
  if position('v_first_cash' in v_def) > 0 then
    raise notice '280: close_pos_shift ya estaba';
    return;
  end if;
  if position(v_decl_old in v_def) = 0 or position(v_open_old in v_def) = 0 then
    raise exception '280: close_pos_shift no tiene la forma esperada';
  end if;
  execute replace(replace(v_def, v_decl_old, v_decl_new), v_open_old, v_open_new);
end
$mig$;

insert into public.schema_migrations (version) values ('280_cierre_caja_primer_conteo') on conflict do nothing;

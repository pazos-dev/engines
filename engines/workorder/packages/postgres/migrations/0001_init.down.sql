-- 0001 down · Reversion de desarrollo: elimina tablas y funciones de WorkOrder; el schema y el libro
-- quedan. No se usa DROP SCHEMA.
drop table workorder.idempotency_keys;
drop table workorder.history;
drop table workorder.note_versions;
drop table workorder.notes;
drop table workorder.order_deadline_changes;
drop table workorder.order_handovers;
drop table workorder.order_closures;
drop table workorder.order_lines;
drop table workorder.order_items;
drop table workorder.order_outputs;
drop table workorder.orders;
drop table workorder.intakes;
drop table workorder.order_counters;

drop function workorder.reject_row_mutation();
drop function workorder.reject_order_identity_change();

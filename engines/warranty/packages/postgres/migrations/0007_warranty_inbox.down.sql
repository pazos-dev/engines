-- 0007 down · Quita el inbox y su trigger/funcion/indices sin tocar grants ni el schema.
drop trigger inbox_message_immutable on warranty.inbox_message;
drop function warranty.reject_inbox_message_mutation();
drop table warranty.inbox_message;

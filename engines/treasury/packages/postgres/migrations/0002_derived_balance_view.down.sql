-- 0002 down · Revierte la vista y la funcion de saldo derivado (desarrollo/tests).
drop view treasury.derived_balances;
drop function treasury.derived_balance_minor(text, text, bigint, bigint[]);

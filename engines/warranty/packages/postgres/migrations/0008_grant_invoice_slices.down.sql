-- 0008 down · Elimina solo los objetos de slices de factura por garantia.
drop table warranty.grant_invoice_slices;
drop function warranty.reject_grant_invoice_slice_mutation();

-- Revierte 0011 (solo desarrollo y tests). La marca sale de los destinos y cierres guardados, asi que
-- volver a aplicar 0011 la repone: una entrada marcada ya no cambia de destino.

alter table workorder.order_items drop column stocked;

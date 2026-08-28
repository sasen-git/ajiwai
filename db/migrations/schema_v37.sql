-- v37: backfill ownership for one-of-one artworks sold before schema_v31.
--
-- Only a single paid order is unambiguous. If an artwork has no paid order or
-- more than one, leave sold_order_id empty for manual reconciliation rather
-- than inventing ownership for a genuinely contested sale.
UPDATE artworks
   SET sold_order_id = (
     SELECT MIN(o.id)
       FROM orders o
      WHERE o.artwork_id = artworks.id
        AND o.payment_status = 'paid'
   )
 WHERE status = 'sold'
   AND sold_order_id IS NULL
   AND 1 = (
     SELECT COUNT(*)
       FROM orders o
      WHERE o.artwork_id = artworks.id
        AND o.payment_status = 'paid'
   );

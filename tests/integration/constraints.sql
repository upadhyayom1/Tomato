BEGIN;
DO $$
DECLARE
  customer uuid := gen_random_uuid();
  restaurant uuid := gen_random_uuid();
  rider uuid := gen_random_uuid();
  delivery uuid := gen_random_uuid();
  first_offer uuid := gen_random_uuid();
  second_offer uuid := gen_random_uuid();
BEGIN
  INSERT INTO "User" (id, role) VALUES (customer,'CUSTOMER'), (restaurant,'RESTAURANT'), (rider,'RIDER');
  INSERT INTO "Customer" (id) VALUES (customer);
  INSERT INTO "Restaurant" (id, lat, lng) VALUES (restaurant, 28, 77);
  INSERT INTO "Rider" (id, capacity) VALUES (rider, 1);
  INSERT INTO "Order" (id,"customerId","restaurantId","dropLat","dropLng",total,status)
    VALUES (delivery,customer,restaurant,28,77,45000,'READY');

  BEGIN
    UPDATE "Rider" SET reserved = -1 WHERE id = rider;
    RAISE EXCEPTION 'negative reservation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE "Rider" SET reserved = 1 WHERE id = rider;
  BEGIN
    UPDATE "Rider" SET active = 1 WHERE id = rider;
    RAISE EXCEPTION 'capacity exceeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO "Offer" (id,"orderId","riderId") VALUES (first_offer,delivery,rider);
  BEGIN
    INSERT INTO "Offer" (id,"orderId","riderId") VALUES (second_offer,delivery,rider);
    RAISE EXCEPTION 'duplicate pending offer accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE "Offer" SET status = 'ACCEPTED' WHERE id = first_offer;
  UPDATE "Rider" SET reserved = 0, active = 1 WHERE id = rider;
  INSERT INTO "Assignment" ("offerId","orderId","riderId") VALUES (first_offer,delivery,rider);
  BEGIN
    INSERT INTO "Offer" (id,"orderId","riderId",status) VALUES (second_offer,delivery,rider,'ACCEPTED');
    INSERT INTO "Assignment" ("offerId","orderId","riderId") VALUES (second_offer,delivery,rider);
    RAISE EXCEPTION 'duplicate assignment accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  IF EXISTS (SELECT FROM "Rider" WHERE id = rider AND (
    active <> (SELECT count(*) FROM "Assignment" WHERE "riderId" = rider AND "releasedAt" IS NULL)
    OR reserved <> (SELECT count(*) FROM "Offer" WHERE "riderId" = rider AND status = 'PENDING')
  )) THEN RAISE EXCEPTION 'rider counters diverged'; END IF;
END $$;
ROLLBACK;

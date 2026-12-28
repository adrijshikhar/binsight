-- Synthetic shop from samples/demo-workload.sql. The routines and seed
-- sequence are producer-only. Each CALL writes a self-contained log.
SET SESSION binlog_row_value_options='';
SET SESSION sql_log_bin=0;
CREATE DATABASE shop;
USE shop;
CREATE TABLE seq (id INT PRIMARY KEY);
INSERT INTO seq WITH RECURSIVE s(n) AS
  (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n < 512)
  SELECT n FROM s;

DELIMITER //
CREATE PROCEDURE batches(n INT, width INT, giant BOOLEAN)
BEGIN
  DECLARE i INT DEFAULT 0;
  IF giant THEN START TRANSACTION; END IF;
  WHILE i < n DO
    IF NOT giant THEN START TRANSACTION; END IF;
    INSERT INTO orders SELECT id, 0, REPEAT('o', 1000) FROM seq WHERE id <= width;
    UPDATE orders SET paid=1;
    DELETE FROM orders;
    UPDATE audit_log SET revision=revision+1;
    IF NOT giant THEN COMMIT; END IF;
    SET i=i+1;
  END WHILE;
  IF giant THEN COMMIT; END IF;
END//

CREATE PROCEDURE segment(n INT, width INT, giant_batches INT)
BEGIN
  CREATE TABLE IF NOT EXISTS orders (id INT PRIMARY KEY, paid INT, detail VARBINARY(1000));
  CREATE TABLE IF NOT EXISTS audit_log (id INT PRIMARY KEY, revision INT, detail VARBINARY(4096));
  CREATE TABLE IF NOT EXISTS scratch (id INT PRIMARY KEY);
  INSERT INTO audit_log VALUES (1,0,REPEAT('a',4096)) ON DUPLICATE KEY UPDATE revision=revision+1;
  CALL batches(n,width,FALSE);
  INSERT INTO scratch VALUES (1);
  INSERT INTO scratch VALUES (2);
  TRUNCATE TABLE scratch;
  IF giant_batches > 0 THEN CALL batches(giant_batches,width,TRUE); END IF;
END//
DELIMITER ;
SET SESSION sql_log_bin=1;

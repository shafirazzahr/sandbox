-- Database-per-service: 7 database + 7 user MySQL; tiap user HANYA berhak atas database miliknya.
-- Dijalankan oleh `npm run db:setup` (atau otomatis oleh container MySQL di Docker). Ganti password di produksi.

CREATE DATABASE IF NOT EXISTS sandbox_identity CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_identity'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_identity.* TO 'sandbox_identity'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_identity'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_identity.* TO 'sandbox_identity'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_request CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_request'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_request.* TO 'sandbox_request'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_request'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_request.* TO 'sandbox_request'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_gpu CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_gpu'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_gpu.* TO 'sandbox_gpu'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_gpu'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_gpu.* TO 'sandbox_gpu'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_catalog CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_catalog'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_catalog.* TO 'sandbox_catalog'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_catalog'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_catalog.* TO 'sandbox_catalog'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_survey CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_survey'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_survey.* TO 'sandbox_survey'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_survey'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_survey.* TO 'sandbox_survey'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_notification CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_notification'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_notification.* TO 'sandbox_notification'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_notification'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_notification.* TO 'sandbox_notification'@'%';

CREATE DATABASE IF NOT EXISTS sandbox_broker CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'sandbox_broker'@'localhost' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_broker.* TO 'sandbox_broker'@'localhost';
CREATE USER IF NOT EXISTS 'sandbox_broker'@'%' IDENTIFIED BY 'akp_demo_pw';
GRANT ALL PRIVILEGES ON sandbox_broker.* TO 'sandbox_broker'@'%';

FLUSH PRIVILEGES;

-- Create six isolated logical databases (one per EduCloud microservice)
-- Executed automatically by PostgreSQL container on first initialization.

CREATE DATABASE educloud_users;
CREATE DATABASE educloud_courses;
CREATE DATABASE educloud_enrollments;
CREATE DATABASE educloud_progress;
CREATE DATABASE educloud_assessments;
CREATE DATABASE educloud_notifications;

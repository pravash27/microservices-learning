# Thin wrapper so Skaffold builds this image and therefore streams its logs
# in `skaffold dev`. Also a place to add config and plugins.
FROM rabbitmq:4-management
COPY 20-logging.conf /etc/rabbitmq/conf.d/20-logging.conf
# Example: enable extra plugins
# RUN rabbitmq-plugins enable --offline rabbitmq_shovel rabbitmq_shovel_management

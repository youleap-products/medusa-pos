set -eu
bin="$PWD/pg/package/native/bin"
export LD_LIBRARY_PATH="$PWD/pg/package/native/lib"
case "$1" in
init) "$bin/initdb" --wal-segsize=1 --locale=C -E UTF8 --no-instructions -D "$PWD/db" --username=poslocal --auth-local=trust --auth-host=reject
printf "host postgres poslocal 127.0.0.1/32 trust\n" >db/pg_hba.conf
cat >>db/postgresql.conf <<EOF
listen_addresses = '127.0.0.1'
port = 59321
unix_socket_directories = ''
unix_socket_permissions = 0700
shared_buffers = '8MB'
min_wal_size = '2MB'
max_wal_size = '12MB'
max_connections = 150
EOF
;;
start) "$bin/pg_ctl" -D "$PWD/db" -w -l "$PWD/pg.log" start;;
stop) "$bin/pg_ctl" -D "$PWD/db" -m fast -w stop;;
esac

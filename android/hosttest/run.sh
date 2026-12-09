#!/bin/sh
# Builds the native engine for this computer (with a stand-in Oboe header) and runs its tests.
set -e
cd "$(dirname "$0")"
g++ -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
  -Ifake -I../app/src/main/cpp ../app/src/main/cpp/Engine.cpp engine_test.cpp -o /tmp/pjs_engine_test -lpthread
/tmp/pjs_engine_test

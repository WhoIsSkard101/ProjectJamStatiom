cmake_minimum_required(VERSION 3.22.1)
project(pjsaudio CXX)

find_package(oboe REQUIRED CONFIG)

add_library(pjsaudio SHARED
    Engine.cpp
    jni.cpp)

target_link_libraries(pjsaudio oboe::oboe android log)

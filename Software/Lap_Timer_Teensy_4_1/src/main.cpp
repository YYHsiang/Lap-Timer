// include the library
#include <main.h>

void setup() {
  Serial.begin(115200);

  LapTimer LT;
  LT.init();
  
  // PingPong
  LT.PingPongInit();
}

void loop() {
  
}

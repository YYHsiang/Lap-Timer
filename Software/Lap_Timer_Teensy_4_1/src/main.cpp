// include the library
#include <main.h>

void setflag(void){
  //TODO: fix this passing non-static function
  LT.PingPongSetFlag();
}

void setup() {
  Serial.begin(115200);

  LT.init();
  
  // PingPong
  LT.PingPongInit(setflag);
}

void loop() {
  LT.PingPongLoop();
}

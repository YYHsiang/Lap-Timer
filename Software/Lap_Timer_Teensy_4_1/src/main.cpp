#include <Arduino.h>
#include <main.h>

LoraSx1262 radio;


void setup() {
  Serial.begin(9600);
  Serial.println("Booted");

  if (!radio.begin()) { //Initialize the radio
    Serial.println("Failed to initialize radio");
  }
  else{
    Serial.println("LoraWAN Ready");
  }

  //TODO: RF_SW
  pinMode(SX1262_RF_SW, OUTPUT);
  switch (mode)
  {
  case MODE_SLAVE:
    digitalWrite(SX1262_RF_SW, HIGH); // transmit
    break;
  case MODE_MASTER:
    digitalWrite(SX1262_RF_SW, HIGH); // receive
    break;
  }
}

void loop() {
  switch (mode){
  case  MODE_SLAVE:
    Serial.print("Transmitting... ");
    radio.transmit(payload_test, strlen(payload_test));
    Serial.println("Done!");

    delay(1000);
    break;
  
  case MODE_MASTER:
    //Receive a packet over radio
    int bytesRead = radio.lora_receive_async(receiveBuff, sizeof(receiveBuff));

    if (bytesRead > -1) {
      //Print the payload out over serial
      Serial.print("Received: ");
      Serial.write(receiveBuff,bytesRead);
      Serial.println(); //Add a newline after printing
    }
    break;
  }
  
}

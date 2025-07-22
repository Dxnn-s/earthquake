import tkinter as tk


HEIGHT = 500
WIDTH = 600

root = tk.Tk()
canvas = tk.Canvas(root, height=HEIGHT, width=WIDTH)
canvas.pack()

frame = tk.Frame(root, bg='blue')

frame.place(relwidth=1, relheight=1)

button = tk.Button(frame, text="Test")
button.pack()

root.mainloop()

#from google.colab import drive
#drive.mount('/content/drive', force_remount=True)

import pandas as pd
import matplotlib.pyplot as plt

data = pd.read_csv('C:/IEPdata/test_data.csv')

#data.head()
plt.figure(figsize=(12,7))
x = data.time
y = data.mag
plt.plot(x,y, ".")

plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')

mtBar = plt.bar(x,y, width = 0.1)

#for annotation
for Y in mtBar:
  plt.annotate(format(Y.get_height(), '.1f'),
                   (Y.get_x() + Y.get_width() / 2,
                    Y.get_height()), ha='center', va='center',
                   size=10, xytext=(0, 6),
                   textcoords='offset points')
#--------#print(data.time[::3])
plt.xticks(data.time[::15])
plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')
#plt.legend()
plt.show()